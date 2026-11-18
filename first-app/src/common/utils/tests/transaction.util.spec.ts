import { Logger } from '@nestjs/common';
import { Connection } from 'mongoose';
import {
  classifyMongoTopology,
  extractReplicaSetName,
  getTopologyDescription,
  hasReplicaSetServer,
  hasRouterServer,
  isConfirmedStandaloneDeployment,
  MongoTopologyClassification,
  runSafeTransaction,
} from '../transaction.util';

describe('MongoDB Topology Detection & runSafeTransaction', () => {
  const originalEnv = process.env.NODE_ENV;
  let mockLogger: Logger;

  beforeEach(() => {
    process.env.NODE_ENV = 'development';
    mockLogger = {
      warn: jest.fn(),
      error: jest.fn(),
      log: jest.fn(),
    } as any;
  });

  afterEach(() => {
    process.env.NODE_ENV = originalEnv;
    jest.clearAllMocks();
  });

  describe('1. Topology Classification (Part A Requirements)', () => {
    it('Single + confirmed Standalone server description: classifies as CONFIRMED_STANDALONE', () => {
      const servers = new Map([
        ['localhost:27017', { type: 'Standalone', setName: null }],
      ]);
      const result = classifyMongoTopology({
        type: 'Single',
        setName: null,
        servers,
      });

      expect(result.classification).toBe(
        MongoTopologyClassification.CONFIRMED_STANDALONE,
      );
      expect(result.reason).toContain('Confirmed Standalone');
      expect(result.topologyType).toBe('Single');
    });

    it('Single + empty servers: classifies as UNKNOWN_OR_UNSUPPORTED (fail closed)', () => {
      const emptyMapServers = new Map();
      const result1 = classifyMongoTopology({
        type: 'Single',
        servers: emptyMapServers,
      });

      expect(result1.classification).toBe(
        MongoTopologyClassification.UNKNOWN_OR_UNSUPPORTED,
      );
      expect(result1.reason).toContain('missing, empty, or unconfirmed server descriptions');

      const emptyObjServers = {};
      const result2 = classifyMongoTopology({
        type: 'Single',
        servers: emptyObjServers,
      });

      expect(result2.classification).toBe(
        MongoTopologyClassification.UNKNOWN_OR_UNSUPPORTED,
      );
    });

    it('Single + Unknown server description: classifies as UNKNOWN_OR_UNSUPPORTED (fail closed)', () => {
      const servers = new Map([
        ['localhost:27017', { type: 'Unknown', setName: null }],
      ]);
      const result = classifyMongoTopology({
        type: 'Single',
        servers,
      });

      expect(result.classification).toBe(
        MongoTopologyClassification.UNKNOWN_OR_UNSUPPORTED,
      );
      expect(result.reason).toContain('missing, empty, or unconfirmed server descriptions');
    });

    it('Single + missing server description: classifies as UNKNOWN_OR_UNSUPPORTED (fail closed)', () => {
      const result = classifyMongoTopology({
        type: 'Single',
        // servers is undefined
      });

      expect(result.classification).toBe(
        MongoTopologyClassification.UNKNOWN_OR_UNSUPPORTED,
      );
      expect(result.reason).toContain('missing, empty, or unconfirmed server descriptions');
    });

    it('Single + Replica Set member (topology-level setName): classifies as TRANSACTION_CAPABLE', () => {
      const servers = new Map([
        ['rs-primary.local:27017', { type: 'RSPrimary', setName: 'rs0' }],
      ]);
      const result = classifyMongoTopology({
        type: 'Single',
        setName: 'rs0',
        servers,
      });

      expect(result.classification).toBe(
        MongoTopologyClassification.TRANSACTION_CAPABLE,
      );
      expect(result.replicaSetName).toBe('rs0');
      expect(result.reason).toContain('Replica Set member');
    });

    it('Single + Replica Set member (server-level setName only): classifies as TRANSACTION_CAPABLE', () => {
      const servers = new Map([
        ['rs-secondary.local:27017', { type: 'RSSecondary', setName: 'cluster-rs' }],
      ]);
      const result = classifyMongoTopology({
        type: 'Single',
        setName: null,
        servers,
      });

      expect(result.classification).toBe(
        MongoTopologyClassification.TRANSACTION_CAPABLE,
      );
      expect(result.replicaSetName).toBe('cluster-rs');
    });

    it('Single + Mongos router: classifies as TRANSACTION_CAPABLE', () => {
      const servers = new Map([
        ['mongos.local:27017', { type: 'Mongos' }],
      ]);
      const result = classifyMongoTopology({
        type: 'Single',
        servers,
      });

      expect(result.classification).toBe(
        MongoTopologyClassification.TRANSACTION_CAPABLE,
      );
      expect(result.reason).toContain('Mongos');
    });

    it('Single + LoadBalancer: classifies as TRANSACTION_CAPABLE', () => {
      const servers = new Map([
        ['lb.local:27017', { type: 'LoadBalancer' }],
      ]);
      const result = classifyMongoTopology({
        type: 'Single',
        servers,
      });

      expect(result.classification).toBe(
        MongoTopologyClassification.TRANSACTION_CAPABLE,
      );
      expect(result.reason).toContain('LoadBalancer');
    });

    it('Unknown topology: classifies as UNKNOWN_OR_UNSUPPORTED', () => {
      const result = classifyMongoTopology({
        type: 'Unknown',
      });

      expect(result.classification).toBe(
        MongoTopologyClassification.UNKNOWN_OR_UNSUPPORTED,
      );
      expect(result.reason).toContain('"Unknown"');
    });

    it('High-level native transaction topologies: ReplicaSetWithPrimary, ReplicaSetNoPrimary, Sharded, LoadBalanced', () => {
      expect(
        classifyMongoTopology({ type: 'ReplicaSetWithPrimary' }).classification,
      ).toBe(MongoTopologyClassification.TRANSACTION_CAPABLE);

      expect(
        classifyMongoTopology({ type: 'ReplicaSetNoPrimary' }).classification,
      ).toBe(MongoTopologyClassification.TRANSACTION_CAPABLE);

      expect(
        classifyMongoTopology({ type: 'Sharded' }).classification,
      ).toBe(MongoTopologyClassification.TRANSACTION_CAPABLE);

      expect(
        classifyMongoTopology({ type: 'LoadBalanced' }).classification,
      ).toBe(MongoTopologyClassification.TRANSACTION_CAPABLE);
    });

    it('Missing or unrecognized topology: classifies as UNKNOWN_OR_UNSUPPORTED', () => {
      expect(classifyMongoTopology(undefined).classification).toBe(
        MongoTopologyClassification.UNKNOWN_OR_UNSUPPORTED,
      );
      expect(classifyMongoTopology({} as any).classification).toBe(
        MongoTopologyClassification.UNKNOWN_OR_UNSUPPORTED,
      );
      expect(
        classifyMongoTopology({ type: 'BogusTopology' }).classification,
      ).toBe(MongoTopologyClassification.UNKNOWN_OR_UNSUPPORTED);
    });
  });

  describe('2. Standalone Detection Guard (isConfirmedStandaloneDeployment)', () => {
    it('returns true ONLY when type is Single, no setName, and all servers are Standalone', () => {
      const validStandalone = {
        type: 'Single',
        servers: new Map([['localhost:27017', { type: 'Standalone' }]]),
      };
      expect(isConfirmedStandaloneDeployment(validStandalone)).toBe(true);
    });

    it('returns false if topology has a setName', () => {
      const withRs = {
        type: 'Single',
        setName: 'rs0',
        servers: new Map([['localhost:27017', { type: 'Standalone' }]]),
      };
      expect(isConfirmedStandaloneDeployment(withRs)).toBe(false);
    });

    it('returns false if servers is missing or empty', () => {
      expect(isConfirmedStandaloneDeployment({ type: 'Single' })).toBe(false);
      expect(
        isConfirmedStandaloneDeployment({ type: 'Single', servers: new Map() }),
      ).toBe(false);
    });

    it('returns false if any server is not Standalone', () => {
      const mixed = {
        type: 'Single',
        servers: new Map([
          ['s1', { type: 'Standalone' }],
          ['s2', { type: 'RSSecondary' }],
        ]),
      };
      expect(isConfirmedStandaloneDeployment(mixed)).toBe(false);
    });
  });

  describe('3. runSafeTransaction Execution Semantics & Safety Invariants', () => {
    const createMockConnection = (topologyDescription?: any) => {
      const mockSession = {
        startTransaction: jest.fn(),
        commitTransaction: jest.fn().mockResolvedValue(undefined),
        abortTransaction: jest.fn().mockResolvedValue(undefined),
        endSession: jest.fn().mockResolvedValue(undefined),
        inTransaction: jest.fn().mockReturnValue(true),
      };

      const mockConnection: any = {
        client: {
          topology: {
            description: topologyDescription,
          },
        },
        startSession: jest.fn().mockResolvedValue(mockSession),
      };

      return { mockConnection, mockSession };
    };

    it('Confirmed standalone + development: executes work(undefined) exactly once', async () => {
      process.env.NODE_ENV = 'development';
      const { mockConnection } = createMockConnection({
        type: 'Single',
        servers: new Map([['localhost:27017', { type: 'Standalone' }]]),
      });

      const work = jest.fn().mockResolvedValue('DEV_STANDALONE_RESULT');

      const result = await runSafeTransaction(
        mockConnection as Connection,
        work,
        mockLogger,
      );

      expect(result).toBe('DEV_STANDALONE_RESULT');
      expect(work).toHaveBeenCalledTimes(1);
      expect(work).toHaveBeenCalledWith(undefined);
      expect(mockConnection.startSession).not.toHaveBeenCalled();
      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.stringContaining('[MongoDB Dev Standalone]'),
      );
    });

    it('Confirmed standalone + production: rejects without executing work', async () => {
      process.env.NODE_ENV = 'production';
      const { mockConnection } = createMockConnection({
        type: 'Single',
        servers: new Map([['localhost:27017', { type: 'Standalone' }]]),
      });

      const work = jest.fn().mockResolvedValue('PROD_RESULT');

      await expect(
        runSafeTransaction(mockConnection as Connection, work, mockLogger),
      ).rejects.toThrow(/standalone topology in production/);

      expect(work).not.toHaveBeenCalled();
      expect(mockConnection.startSession).not.toHaveBeenCalled();
    });

    it('ReplicaSetWithPrimary: starts a transaction, executes work(session), and commits', async () => {
      const { mockConnection, mockSession } = createMockConnection({
        type: 'ReplicaSetWithPrimary',
        setName: 'rs0',
      });

      const work = jest.fn().mockResolvedValue('TX_SUCCESS');

      const result = await runSafeTransaction(
        mockConnection as Connection,
        work,
        mockLogger,
      );

      expect(result).toBe('TX_SUCCESS');
      expect(mockConnection.startSession).toHaveBeenCalledTimes(1);
      expect(mockSession.startTransaction).toHaveBeenCalledTimes(1);
      expect(work).toHaveBeenCalledWith(mockSession);
      expect(mockSession.commitTransaction).toHaveBeenCalledTimes(1);
      expect(mockSession.abortTransaction).not.toHaveBeenCalled();
      expect(mockSession.endSession).toHaveBeenCalledTimes(1);
    });

    it('Sharded: starts a transaction', async () => {
      const { mockConnection, mockSession } = createMockConnection({
        type: 'Sharded',
      });

      const work = jest.fn().mockResolvedValue('SHARDED_SUCCESS');

      const result = await runSafeTransaction(
        mockConnection as Connection,
        work,
        mockLogger,
      );

      expect(result).toBe('SHARDED_SUCCESS');
      expect(mockConnection.startSession).toHaveBeenCalledTimes(1);
      expect(mockSession.startTransaction).toHaveBeenCalledTimes(1);
      expect(work).toHaveBeenCalledWith(mockSession);
      expect(mockSession.commitTransaction).toHaveBeenCalledTimes(1);
      expect(mockSession.endSession).toHaveBeenCalledTimes(1);
    });

    it('LoadBalanced: does not get classified as standalone and starts a transaction', async () => {
      const { mockConnection, mockSession } = createMockConnection({
        type: 'LoadBalanced',
      });

      const work = jest.fn().mockResolvedValue('LB_SUCCESS');

      const result = await runSafeTransaction(
        mockConnection as Connection,
        work,
        mockLogger,
      );

      expect(result).toBe('LB_SUCCESS');
      expect(mockConnection.startSession).toHaveBeenCalledTimes(1);
      expect(mockSession.startTransaction).toHaveBeenCalledTimes(1);
      expect(work).toHaveBeenCalledWith(mockSession);
      expect(mockSession.commitTransaction).toHaveBeenCalledTimes(1);
      expect(mockSession.endSession).toHaveBeenCalledTimes(1);
    });

    it('Single + valid replica set identity: does not get classified as standalone and starts a transaction', async () => {
      const { mockConnection, mockSession } = createMockConnection({
        type: 'Single',
        setName: 'rs-member-direct',
        servers: new Map([['rs.primary:27017', { type: 'RSPrimary', setName: 'rs-member-direct' }]]),
      });

      const work = jest.fn().mockResolvedValue('DIRECT_RS_SUCCESS');

      const result = await runSafeTransaction(
        mockConnection as Connection,
        work,
        mockLogger,
      );

      expect(result).toBe('DIRECT_RS_SUCCESS');
      expect(mockConnection.startSession).toHaveBeenCalledTimes(1);
      expect(mockSession.startTransaction).toHaveBeenCalledTimes(1);
      expect(work).toHaveBeenCalledWith(mockSession);
      expect(mockSession.commitTransaction).toHaveBeenCalledTimes(1);
      expect(mockSession.endSession).toHaveBeenCalledTimes(1);
    });

    it('Unknown topology: rejects without executing work (fail closed)', async () => {
      const { mockConnection } = createMockConnection({
        type: 'Unknown',
      });

      const work = jest.fn().mockResolvedValue('UNKNOWN_RESULT');

      await expect(
        runSafeTransaction(mockConnection as Connection, work, mockLogger),
      ).rejects.toThrow(/Unable to determine MongoDB transaction capability/);

      expect(work).not.toHaveBeenCalled();
      expect(mockConnection.startSession).not.toHaveBeenCalled();
    });

    it('Single with missing or unconfirmed servers: rejects without executing work (fail closed)', async () => {
      const { mockConnection } = createMockConnection({
        type: 'Single',
        // Missing servers collection
      });

      const work = jest.fn().mockResolvedValue('UNCONFIRMED_RESULT');

      await expect(
        runSafeTransaction(mockConnection as Connection, work, mockLogger),
      ).rejects.toThrow(/missing, empty, or unconfirmed server descriptions/);

      expect(work).not.toHaveBeenCalled();
      expect(mockConnection.startSession).not.toHaveBeenCalled();
    });

    it('Transaction callback failure: aborts and rethrows the original error', async () => {
      const { mockConnection, mockSession } = createMockConnection({
        type: 'ReplicaSetWithPrimary',
        setName: 'rs0',
      });

      const originalError = new Error('Database write operation failed');
      const work = jest.fn().mockRejectedValue(originalError);

      await expect(
        runSafeTransaction(mockConnection as Connection, work, mockLogger),
      ).rejects.toThrow('Database write operation failed');

      expect(mockSession.startTransaction).toHaveBeenCalledTimes(1);
      expect(mockSession.abortTransaction).toHaveBeenCalledTimes(1);
      expect(mockSession.commitTransaction).not.toHaveBeenCalled();
      expect(mockSession.endSession).toHaveBeenCalledTimes(1);
    });

    it('Preserves original operation error when abortTransaction also fails', async () => {
      const { mockConnection, mockSession } = createMockConnection({
        type: 'ReplicaSetWithPrimary',
        setName: 'rs0',
      });

      const originalError = new Error('Original business constraint violation');
      mockSession.abortTransaction.mockRejectedValue(
        new Error('Socket disconnected during abort'),
      );

      const work = jest.fn().mockRejectedValue(originalError);

      await expect(
        runSafeTransaction(mockConnection as Connection, work, mockLogger),
      ).rejects.toThrow('Original business constraint violation');

      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Failed to abort transaction cleanly'),
      );
      expect(mockSession.endSession).toHaveBeenCalledTimes(1);
    });

    it('Commit failure: does not execute work again and calls endSession', async () => {
      const { mockConnection, mockSession } = createMockConnection({
        type: 'ReplicaSetWithPrimary',
        setName: 'rs0',
      });

      const commitError = new Error('TransientTransactionError: WriteConflict');
      mockSession.commitTransaction.mockRejectedValue(commitError);

      const work = jest.fn().mockResolvedValue('WORK_RESULT');

      await expect(
        runSafeTransaction(mockConnection as Connection, work, mockLogger),
      ).rejects.toThrow('TransientTransactionError: WriteConflict');

      // Crucial: work must have been executed exactly once; NEVER retried non-transactionally!
      expect(work).toHaveBeenCalledTimes(1);
      expect(mockSession.endSession).toHaveBeenCalledTimes(1);
    });

    it('Session cleanup: endSession() is called in all paths', async () => {
      const { mockConnection, mockSession } = createMockConnection({
        type: 'ReplicaSetWithPrimary',
        setName: 'rs0',
      });

      const work = jest.fn().mockResolvedValue('CLEANUP_TEST');

      await runSafeTransaction(mockConnection as Connection, work);

      expect(mockSession.endSession).toHaveBeenCalledTimes(1);
    });

    describe('4. Official MongoDB Driver Transaction Retry Policy', () => {
      it('TransientTransactionError: retries work(session) within bounded attempts and succeeds', async () => {
        const { mockConnection, mockSession } = createMockConnection({
          type: 'ReplicaSetWithPrimary',
          setName: 'rs0',
        });

        const transientErr = new Error('WriteConflict');
        (transientErr as any).hasErrorLabel = (label: string) => label === 'TransientTransactionError';

        const work = jest
          .fn()
          .mockRejectedValueOnce(transientErr)
          .mockResolvedValueOnce('RETRY_SUCCESS');

        const result = await runSafeTransaction(
          mockConnection as Connection,
          work,
          mockLogger,
        );

        expect(result).toBe('RETRY_SUCCESS');
        expect(work).toHaveBeenCalledTimes(2);
        expect(mockSession.startTransaction).toHaveBeenCalledTimes(2);
        expect(mockSession.abortTransaction).toHaveBeenCalledTimes(1);
        expect(mockSession.commitTransaction).toHaveBeenCalledTimes(1);
        expect(mockSession.endSession).toHaveBeenCalledTimes(1);
      });

      it('TransientTransactionError: exhausts MAX_TRANSACTION_RETRIES and throws', async () => {
        const { mockConnection, mockSession } = createMockConnection({
          type: 'ReplicaSetWithPrimary',
          setName: 'rs0',
        });

        const transientErr = new Error('Persistent WriteConflict');
        (transientErr as any).hasErrorLabel = (label: string) => label === 'TransientTransactionError';

        const work = jest.fn().mockRejectedValue(transientErr);

        await expect(
          runSafeTransaction(mockConnection as Connection, work, mockLogger),
        ).rejects.toThrow('Persistent WriteConflict');

        expect(work).toHaveBeenCalledTimes(3);
        expect(mockSession.startTransaction).toHaveBeenCalledTimes(3);
        expect(mockSession.abortTransaction).toHaveBeenCalledTimes(3);
        expect(mockSession.commitTransaction).not.toHaveBeenCalled();
        expect(mockSession.endSession).toHaveBeenCalledTimes(1);
      });

      it('UnknownTransactionCommitResult: retries commitTransaction() specifically without re-executing work', async () => {
        const { mockConnection, mockSession } = createMockConnection({
          type: 'ReplicaSetWithPrimary',
          setName: 'rs0',
        });

        const unknownCommitErr = new Error('Network timeout during commit');
        (unknownCommitErr as any).hasErrorLabel = (label: string) =>
          label === 'UnknownTransactionCommitResult';

        mockSession.commitTransaction
          .mockRejectedValueOnce(unknownCommitErr)
          .mockResolvedValueOnce(undefined);

        const work = jest.fn().mockResolvedValue('COMMIT_RETRY_SUCCESS');

        const result = await runSafeTransaction(
          mockConnection as Connection,
          work,
          mockLogger,
        );

        expect(result).toBe('COMMIT_RETRY_SUCCESS');
        // Critical invariant: work must NOT be re-executed when commit retries!
        expect(work).toHaveBeenCalledTimes(1);
        expect(mockSession.commitTransaction).toHaveBeenCalledTimes(2);
        expect(mockSession.abortTransaction).not.toHaveBeenCalled();
        expect(mockSession.endSession).toHaveBeenCalledTimes(1);
      });

      it('UnknownTransactionCommitResult: exhausts MAX_COMMIT_RETRIES and throws', async () => {
        const { mockConnection, mockSession } = createMockConnection({
          type: 'ReplicaSetWithPrimary',
          setName: 'rs0',
        });

        const unknownCommitErr = new Error('Permanent commit failure');
        (unknownCommitErr as any).hasErrorLabel = (label: string) =>
          label === 'UnknownTransactionCommitResult';

        mockSession.commitTransaction.mockRejectedValue(unknownCommitErr);

        const work = jest.fn().mockResolvedValue('WILL_FAIL_ON_COMMIT');

        await expect(
          runSafeTransaction(mockConnection as Connection, work, mockLogger),
        ).rejects.toThrow('Permanent commit failure');

        expect(work).toHaveBeenCalledTimes(1);
        expect(mockSession.commitTransaction).toHaveBeenCalledTimes(3);
        expect(mockSession.endSession).toHaveBeenCalledTimes(1);
      });
    });
  });
});
