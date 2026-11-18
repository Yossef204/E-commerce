import { Connection, ClientSession, mongo } from 'mongoose';
import { Logger } from '@nestjs/common';

/**
 * Driver-level description of a MongoDB server instance.
 */
export interface MongoServerDescription {
  type?: string;
  setName?: string | null;
}

/**
 * Driver-level description of the cluster topology.
 */
export interface MongoTopologyDescription {
  type?: string;
  setName?: string | null;
  servers?: Map<string, MongoServerDescription> | Record<string, MongoServerDescription>;
}

/**
 * Minimal structural shape of the MongoClient exposed by Mongoose Connection.
 */
export interface MongoClientLike {
  topology?: {
    description?: MongoTopologyDescription;
  };
}

/**
 * Canonical classification of the MongoDB deployment for transaction execution.
 */
export enum MongoTopologyClassification {
  TRANSACTION_CAPABLE = 'TRANSACTION_CAPABLE',
  CONFIRMED_STANDALONE = 'CONFIRMED_STANDALONE',
  UNKNOWN_OR_UNSUPPORTED = 'UNKNOWN_OR_UNSUPPORTED',
}

export interface TopologyClassificationResult {
  classification: MongoTopologyClassification;
  reason: string;
  topologyType?: string;
  replicaSetName?: string | null;
}

export const MAX_TRANSACTION_RETRIES = 3;
export const MAX_COMMIT_RETRIES = 3;

const REPLICA_SET_SERVER_TYPES = new Set<string>([
  mongo.ServerType?.RSPrimary ?? 'RSPrimary',
  mongo.ServerType?.RSSecondary ?? 'RSSecondary',
  mongo.ServerType?.RSArbiter ?? 'RSArbiter',
  mongo.ServerType?.RSOther ?? 'RSOther',
  mongo.ServerType?.RSGhost ?? 'RSGhost',
]);

const ROUTER_SERVER_TYPES = new Set<string>([
  mongo.ServerType?.Mongos ?? 'Mongos',
  mongo.ServerType?.LoadBalancer ?? 'LoadBalancer',
]);

/**
 * Safely extracts the topology description from a Mongoose Connection.
 * Prefers the public Connection.getClient() API, with fallback to internal connection.client.
 */
export function getTopologyDescription(
  connection: Connection,
): MongoTopologyDescription | undefined {
  if (!connection) {
    return undefined;
  }

  const client: MongoClientLike | undefined =
    typeof (connection as any).getClient === 'function'
      ? (connection as any).getClient()
      : (connection as any).client;

  return client?.topology?.description;
}

/**
 * Extracts the replica set name from the topology description or individual server descriptions.
 */
export function extractReplicaSetName(
  description?: MongoTopologyDescription,
): string | null {
  if (!description) {
    return null;
  }

  // 1. Topology-level setName (ReplicaSet topologies or single direct connection with known RS)
  if (
    typeof description.setName === 'string' &&
    description.setName.trim().length > 0
  ) {
    return description.setName.trim();
  }

  // 2. Server-level setName in the servers collection (Map or plain object)
  const servers = description.servers;
  if (servers) {
    const serverList =
      servers instanceof Map
        ? Array.from(servers.values())
        : Object.values(servers);

    for (const server of serverList) {
      if (
        typeof server?.setName === 'string' &&
        server.setName.trim().length > 0
      ) {
        return server.setName.trim();
      }
    }
  }

  return null;
}

/**
 * Checks whether any server in the topology description has an explicit Replica Set server type.
 */
export function hasReplicaSetServer(
  description?: MongoTopologyDescription,
): boolean {
  const servers = description?.servers;
  if (!servers) return false;

  const serverList =
    servers instanceof Map
      ? Array.from(servers.values())
      : Object.values(servers);

  return serverList.some(
    (s) => s?.type && REPLICA_SET_SERVER_TYPES.has(s.type),
  );
}

/**
 * Checks whether any server in the topology description is a router or load balancer.
 */
export function hasRouterServer(
  description?: MongoTopologyDescription,
): boolean {
  const servers = description?.servers;
  if (!servers) return false;

  const serverList =
    servers instanceof Map
      ? Array.from(servers.values())
      : Object.values(servers);

  return serverList.some((s) => s?.type && ROUTER_SERVER_TYPES.has(s.type));
}

/**
 * Positively identifies whether the deployment is a confirmed standalone mongod server.
 *
 * Requirements:
 * 1. Topology type must be 'Single'.
 * 2. Topology-level setName must be missing/null/empty.
 * 3. The servers collection must be present and non-empty.
 * 4. Every server in the servers collection must have server.type === 'Standalone'.
 * 5. No server may possess a replica set name.
 * 6. Missing, empty, or unknown server descriptions return false (fail closed).
 */
export function isConfirmedStandaloneDeployment(
  description?: MongoTopologyDescription,
): boolean {
  if (!description) return false;

  const topologyType = description.type;
  if (
    topologyType !== (mongo.TopologyType?.Single ?? 'Single') &&
    topologyType !== 'Single'
  ) {
    return false;
  }

  // If topology-level setName exists, it is connected to a replica set, NOT standalone
  if (
    typeof description.setName === 'string' &&
    description.setName.trim().length > 0
  ) {
    return false;
  }

  const servers = description.servers;
  if (!servers) {
    return false;
  }

  const serverList =
    servers instanceof Map
      ? Array.from(servers.values())
      : Object.values(servers);

  if (serverList.length === 0) {
    return false;
  }

  const standaloneType = mongo.ServerType?.Standalone ?? 'Standalone';

  return serverList.every(
    (s) =>
      s &&
      s.type === standaloneType &&
      (!s.setName || s.setName.trim().length === 0),
  );
}

/**
 * Classifies MongoDB deployment topology into actionable transaction categories.
 * Fails closed on missing, unknown, or unrecognized topology configurations.
 *
 * Note on Architectural Invariants:
 * - Deployment Transaction Support: Evaluates whether the underlying deployment architecture
 *   supports multi-document transactions (Replica Set, Sharded, LoadBalanced).
 * - Primary Availability: Even in a transaction-capable deployment, an active primary may be
 *   temporarily electing (ReplicaSetNoPrimary). Transactions are supported by the deployment
 *   and must NEVER be downgraded to non-transactional standalone execution.
 */
export function classifyMongoTopology(
  description?: MongoTopologyDescription,
): TopologyClassificationResult {
  if (!description || !description.type) {
    return {
      classification: MongoTopologyClassification.UNKNOWN_OR_UNSUPPORTED,
      reason: 'MongoDB topology description or topology type is missing or undefined.',
    };
  }

  const topologyType = description.type;

  // 1. Explicitly check for Unknown topology type
  if (
    topologyType === (mongo.TopologyType?.Unknown ?? 'Unknown') ||
    topologyType === 'Unknown'
  ) {
    return {
      classification: MongoTopologyClassification.UNKNOWN_OR_UNSUPPORTED,
      reason: 'MongoDB topology type is "Unknown". Driver connection may still be initializing or disconnected.',
      topologyType,
    };
  }

  // 2. High-level topologies that natively support multi-document transactions:
  //    - ReplicaSetWithPrimary
  //    - ReplicaSetNoPrimary (RS undergoing election or failover; deployment is transaction-capable)
  //    - Sharded (mongos cluster routing transactions across shards)
  //    - LoadBalanced (MongoDB 5.0+ LoadBalanced / Atlas Serverless with pinned transactions)
  if (
    topologyType ===
      (mongo.TopologyType?.ReplicaSetWithPrimary ?? 'ReplicaSetWithPrimary') ||
    topologyType ===
      (mongo.TopologyType?.ReplicaSetNoPrimary ?? 'ReplicaSetNoPrimary') ||
    topologyType === (mongo.TopologyType?.Sharded ?? 'Sharded') ||
    topologyType === (mongo.TopologyType?.LoadBalanced ?? 'LoadBalanced')
  ) {
    return {
      classification: MongoTopologyClassification.TRANSACTION_CAPABLE,
      reason: `Topology "${topologyType}" natively supports multi-document transactions.`,
      topologyType,
    };
  }

  // 3. TopologyType.Single:
  //    Could be:
  //    a) Direct connection to a Replica Set member (e.g. ?directConnection=true) -> Supports transactions!
  //    b) Direct connection to a Mongos router or LoadBalancer -> Supports transactions!
  //    c) Positively confirmed standalone mongod (server.type === 'Standalone') -> Standalone
  //    d) Missing, empty, or unknown server descriptions -> UNKNOWN_OR_UNSUPPORTED (fail closed)
  if (
    topologyType === (mongo.TopologyType?.Single ?? 'Single') ||
    topologyType === 'Single'
  ) {
    const replicaSetName = extractReplicaSetName(description);
    const isRsMember =
      Boolean(replicaSetName) || hasReplicaSetServer(description);

    if (isRsMember) {
      return {
        classification: MongoTopologyClassification.TRANSACTION_CAPABLE,
        reason: `Single-host direct connection to a Replica Set member (replicaSetName: "${replicaSetName ?? 'detected'}"). Transactions supported.`,
        topologyType,
        replicaSetName,
      };
    }

    if (hasRouterServer(description)) {
      return {
        classification: MongoTopologyClassification.TRANSACTION_CAPABLE,
        reason: 'Single-host direct connection to a Mongos router or LoadBalancer. Transactions supported.',
        topologyType,
      };
    }

    // Must ONLY be classified as CONFIRMED_STANDALONE when positively identified by server description
    if (isConfirmedStandaloneDeployment(description)) {
      return {
        classification: MongoTopologyClassification.CONFIRMED_STANDALONE,
        reason: 'Confirmed Standalone MongoDB server (type: "Single", serverType: "Standalone", no replica set identity).',
        topologyType,
      };
    }

    // Missing, empty, or unconfirmed server descriptions fail closed
    return {
      classification: MongoTopologyClassification.UNKNOWN_OR_UNSUPPORTED,
      reason: 'Single topology has missing, empty, or unconfirmed server descriptions. Cannot positively confirm Standalone deployment.',
      topologyType,
    };
  }

  // 4. Any other unrecognized or unsupported topology type: fail closed
  return {
    classification: MongoTopologyClassification.UNKNOWN_OR_UNSUPPORTED,
    reason: `Unrecognized or unsupported MongoDB topology type: "${topologyType}".`,
    topologyType,
  };
}

/**
 * Executes operations in a MongoDB transaction if a transaction-capable topology is detected.
 * Implements the official MongoDB Driver Transaction Retry Policy.
 *
 * Safety Invariants:
 * 1. Confirmed Standalone execution without transactions is permitted ONLY in development environments.
 * 2. In production, confirmed standalone deployments strictly throw a configuration error.
 * 3. Unknown, missing, or unrecognized topology configurations fail closed by throwing a configuration error.
 * 4. TransientTransactionError is retried in a bounded loop (up to MAX_TRANSACTION_RETRIES) using the session.
 * 5. UnknownTransactionCommitResult specifically retries commitTransaction() without re-executing work().
 * 6. A failed transaction is NEVER retried without session isolation.
 * 7. If abortTransaction fails, the original operation error is strictly preserved.
 * 8. session.endSession() is always guaranteed in the finally block.
 */
export async function runSafeTransaction<T>(
  connection: Connection,
  work: (session?: ClientSession) => Promise<T>,
  logger?: Logger,
): Promise<T> {
  const isProduction = process.env.NODE_ENV === 'production';
  const description = getTopologyDescription(connection);
  const { classification, reason } = classifyMongoTopology(description);

  // 1. Fail closed on unknown, missing, or unrecognized topology states
  if (classification === MongoTopologyClassification.UNKNOWN_OR_UNSUPPORTED) {
    throw new Error(
      `[MongoDB Configuration Error] Unable to determine MongoDB transaction capability: ${reason}`,
    );
  }

  // 2. Handle confirmed standalone deployments
  if (classification === MongoTopologyClassification.CONFIRMED_STANDALONE) {
    if (isProduction) {
      throw new Error(
        `[MongoDB Configuration Error] MongoDB transactions are unsupported on standalone topology in production. A Replica Set or Sharded cluster is strictly required. (${reason})`,
      );
    }

    if (logger) {
      logger.warn(
        `[MongoDB Dev Standalone] ${reason} Executing operations sequentially without transaction session in development environment.`,
      );
    }

    // Notice: Standalone execution does NOT provide atomic rollbacks.
    return await work(undefined);
  }

  // 3. Topology is TRANSACTION_CAPABLE: execute inside ClientSession transaction with official retry policy
  let session: ClientSession | null = null;
  try {
    session = await connection.startSession();

    let transactionAttempt = 0;
    while (true) {
      transactionAttempt++;
      try {
        session.startTransaction();

        const result = await work(session);

        // Bounded retry loop for commitTransaction on UnknownTransactionCommitResult
        let commitAttempt = 0;
        while (true) {
          commitAttempt++;
          try {
            await session.commitTransaction();
            return result;
          } catch (commitErr: any) {
            const isUnknownCommitResult =
              typeof commitErr?.hasErrorLabel === 'function' &&
              commitErr.hasErrorLabel('UnknownTransactionCommitResult');

            if (isUnknownCommitResult && commitAttempt < MAX_COMMIT_RETRIES) {
              if (logger) {
                logger.warn(
                  `[MongoDB Transaction] UnknownTransactionCommitResult on commit attempt ${commitAttempt}. Retrying commitTransaction()...`,
                );
              }
              const commitBackoff =
                Math.min(25 * Math.pow(2, commitAttempt - 1), 200) +
                Math.random() * 25;
              await new Promise((resolve) => setTimeout(resolve, commitBackoff));
              continue;
            }

            // Propagate commitErr out so outer catch can check for TransientTransactionError or abort/throw
            throw commitErr;
          }
        }
      } catch (err: any) {
        if (session) {
          const inTx =
            typeof session.inTransaction === 'function'
              ? session.inTransaction()
              : true;

          if (inTx) {
            try {
              await session.abortTransaction();
            } catch (abortErr: any) {
              if (logger) {
                logger.warn(
                  `Failed to abort transaction cleanly: ${abortErr?.message}`,
                );
              }
            }
          }
        }

        const isTransientTxError =
          typeof err?.hasErrorLabel === 'function' &&
          err.hasErrorLabel('TransientTransactionError');

        if (isTransientTxError && transactionAttempt < MAX_TRANSACTION_RETRIES) {
          if (logger) {
            logger.warn(
              `[MongoDB Transaction] TransientTransactionError on attempt ${transactionAttempt}. Retrying transaction with session isolation...`,
            );
          }
          const txBackoff =
            Math.min(50 * Math.pow(2, transactionAttempt - 1), 300) +
            Math.random() * 50;
          await new Promise((resolve) => setTimeout(resolve, txBackoff));
          continue;
        }

        // Never retry work(undefined) when an active transaction throws.
        // Propagate the original failure immediately to maintain strict isolation and data integrity.
        throw err;
      }
    }
  } finally {
    if (session) {
      try {
        await session.endSession();
      } catch (_) {}
    }
  }
}
