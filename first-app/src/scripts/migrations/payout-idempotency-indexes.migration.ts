import { Collection } from 'mongodb';

export interface PayoutIndexPreflightReport {
  duplicateIdempotencyKeys: number;
  duplicateClientReferences: number;
  duplicateProviderTransactions: number;
  safeToMigrate: boolean;
}

/**
 * Read-only preflight check before creating partial unique indexes on PayoutRequest.
 * Returns aggregate counts only (no sensitive data or record dumps).
 */
export async function preflightCheckPayoutIndexes(
  collection: Collection,
): Promise<PayoutIndexPreflightReport> {
  const [dupIdem, dupClientRef, dupProviderTx] = await Promise.all([
    collection
      .aggregate([
        { $match: { idempotencyKey: { $type: 'string', $gt: '' } } },
        { $group: { _id: { sellingEntityId: '$sellingEntityId', idempotencyKey: '$idempotencyKey' }, count: { $sum: 1 } } },
        { $match: { count: { $gt: 1 } } },
        { $count: 'total' },
      ])
      .toArray(),
    collection
      .aggregate([
        { $match: { clientReferenceId: { $type: 'string', $gt: '' } } },
        { $group: { _id: '$clientReferenceId', count: { $sum: 1 } } },
        { $match: { count: { $gt: 1 } } },
        { $count: 'total' },
      ])
      .toArray(),
    collection
      .aggregate([
        { $match: { providerTransactionId: { $type: 'string', $gt: '' } } },
        { $group: { _id: '$providerTransactionId', count: { $sum: 1 } } },
        { $match: { count: { $gt: 1 } } },
        { $count: 'total' },
      ])
      .toArray(),
  ]);

  const duplicateIdempotencyKeys = dupIdem[0]?.total ?? 0;
  const duplicateClientReferences = dupClientRef[0]?.total ?? 0;
  const duplicateProviderTransactions = dupProviderTx[0]?.total ?? 0;

  return {
    duplicateIdempotencyKeys,
    duplicateClientReferences,
    duplicateProviderTransactions,
    safeToMigrate:
      duplicateIdempotencyKeys === 0 &&
      duplicateClientReferences === 0 &&
      duplicateProviderTransactions === 0,
  };
}

export async function up(collection: Collection): Promise<void> {
  const report = await preflightCheckPayoutIndexes(collection);
  if (!report.safeToMigrate) {
    throw new Error(
      `[PayoutIndexMigration] Preflight failed: duplicates found (${JSON.stringify(report)})`,
    );
  }

  const existing = await collection.indexes();
  const names = new Set(existing.map((i) => i.name));

  // MongoDB does not allow two indexes with the same key pattern and different options
  // (IndexOptionsConflict), so legacy indexes must be dropped after preflight passes.
  for (const legacyName of [
    'sellingEntityId_1_idempotencyKey_1',
    'clientReferenceId_1',
    'providerTransactionId_1',
  ]) {
    if (names.has(legacyName)) {
      await collection.dropIndex(legacyName);
    }
  }

  await collection.createIndex(
    { sellingEntityId: 1, idempotencyKey: 1 },
    {
      unique: true,
      partialFilterExpression: { idempotencyKey: { $type: 'string', $gt: '' } },
      name: 'idx_payout_entity_idempotency_partial',
    },
  );
  await collection.createIndex(
    { clientReferenceId: 1 },
    {
      unique: true,
      partialFilterExpression: { clientReferenceId: { $type: 'string', $gt: '' } },
      name: 'idx_payout_client_ref_unique',
    },
  );
  await collection.createIndex(
    { providerTransactionId: 1 },
    {
      unique: true,
      partialFilterExpression: { providerTransactionId: { $type: 'string', $gt: '' } },
      name: 'idx_payout_provider_tx_unique',
    },
  );
}

export async function down(collection: Collection): Promise<void> {
  const existing = await collection.indexes();
  const names = new Set(existing.map((i) => i.name));
  for (const idxName of [
    'idx_payout_entity_idempotency_partial',
    'idx_payout_client_ref_unique',
    'idx_payout_provider_tx_unique',
  ]) {
    if (names.has(idxName)) {
      await collection.dropIndex(idxName);
    }
  }

  await collection.createIndex(
    { sellingEntityId: 1, idempotencyKey: 1 },
    { unique: true, sparse: true, name: 'sellingEntityId_1_idempotencyKey_1' },
  );
  await collection.createIndex({ clientReferenceId: 1 }, { sparse: true, name: 'clientReferenceId_1' });
  await collection.createIndex({ providerTransactionId: 1 }, { sparse: true, name: 'providerTransactionId_1' });
}
