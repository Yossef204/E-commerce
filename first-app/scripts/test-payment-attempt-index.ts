import { MongoClient, ObjectId } from 'mongodb';
import * as dotenv from 'dotenv';
import * as path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

async function runIndexVerification() {
  const uri = process.env.DB_URL;
  if (!uri) throw new Error('DB_URL is missing');
  const client = new MongoClient(uri);
  await client.connect();
  const db = client.db();
  const coll = db.collection('paymentattempts');

  console.log('=== 1. Checking / Upgrading Index on paymentattempts ===');
  const existingIndexes = await coll.indexes();
  const targetIndex = existingIndexes.find(i => i.name === 'provider_1_providerTransactionId_1');
  
  const needsRecreation = !targetIndex || 
    !targetIndex.partialFilterExpression || 
    !targetIndex.partialFilterExpression.providerTransactionId ||
    targetIndex.partialFilterExpression.providerTransactionId.$gt !== '';

  if (targetIndex && needsRecreation) {
    console.log('Dropping outdated provider_1_providerTransactionId_1 index...');
    await coll.dropIndex('provider_1_providerTransactionId_1');
  }

  if (needsRecreation) {
    console.log('Creating hardened provider_1_providerTransactionId_1 index with $gt: "" ...');
    await coll.createIndex(
      { provider: 1, providerTransactionId: 1 },
      {
        name: 'provider_1_providerTransactionId_1',
        unique: true,
        partialFilterExpression: {
          providerTransactionId: { $type: 'string', $gt: '' },
        },
      },
    );
  }

  const updatedIndexes = await coll.indexes();
  const verifiedIndex = updatedIndexes.find(i => i.name === 'provider_1_providerTransactionId_1');
  console.log('Deployed Index Definition:', JSON.stringify(verifiedIndex, null, 2));

  console.log('\n=== 2. Running Live Uniqueness & Collision Tests ===');
  const testIds: ObjectId[] = [];
  const testPrefix = `idx-test-${Date.now()}`;

  try {
    // Test A: Multiple attempts with undefined providerTransactionId
    const docA1 = {
      _id: new ObjectId(),
      paymentId: new ObjectId(),
      orderId: new ObjectId(),
      attemptId: `${testPrefix}-undef-1`,
      provider: 'PAYMOB',
      merchantOrderReference: `MO-${testPrefix}-undef-1`,
      amountCents: 1000,
      currency: 'EGP',
      paymentMethod: 'CARD',
      status: 'INITIATED',
    };
    const docA2 = {
      ...docA1,
      _id: new ObjectId(),
      attemptId: `${testPrefix}-undef-2`,
      merchantOrderReference: `MO-${testPrefix}-undef-2`,
    };
    await coll.insertMany([docA1, docA2]);
    testIds.push(docA1._id, docA2._id);
    console.log('✓ [PASS] Multiple documents with undefined providerTransactionId allowed.');

    // Test B: Multiple attempts with null providerTransactionId
    const docB1 = {
      _id: new ObjectId(),
      paymentId: new ObjectId(),
      orderId: new ObjectId(),
      attemptId: `${testPrefix}-null-1`,
      provider: 'PAYMOB',
      providerTransactionId: null as any,
      merchantOrderReference: `MO-${testPrefix}-null-1`,
      amountCents: 1000,
      currency: 'EGP',
      paymentMethod: 'CARD',
      status: 'INITIATED',
    };
    const docB2 = {
      ...docB1,
      _id: new ObjectId(),
      attemptId: `${testPrefix}-null-2`,
      merchantOrderReference: `MO-${testPrefix}-null-2`,
    };
    await coll.insertMany([docB1, docB2]);
    testIds.push(docB1._id, docB2._id);
    console.log('✓ [PASS] Multiple documents with null providerTransactionId allowed.');

    // Test C: Multiple attempts with empty string "" providerTransactionId
    const docC1 = {
      _id: new ObjectId(),
      paymentId: new ObjectId(),
      orderId: new ObjectId(),
      attemptId: `${testPrefix}-empty-1`,
      provider: 'PAYMOB',
      providerTransactionId: '',
      merchantOrderReference: `MO-${testPrefix}-empty-1`,
      amountCents: 1000,
      currency: 'EGP',
      paymentMethod: 'CARD',
      status: 'INITIATED',
    };
    const docC2 = {
      ...docC1,
      _id: new ObjectId(),
      attemptId: `${testPrefix}-empty-2`,
      merchantOrderReference: `MO-${testPrefix}-empty-2`,
    };
    await coll.insertMany([docC1, docC2]);
    testIds.push(docC1._id, docC2._id);
    console.log('✓ [PASS] Multiple documents with empty string "" providerTransactionId allowed (no collision).');

    // Test D: Distinct valid providerTransactionId values succeed
    const docD1 = {
      _id: new ObjectId(),
      paymentId: new ObjectId(),
      orderId: new ObjectId(),
      attemptId: `${testPrefix}-txn-1`,
      provider: 'PAYMOB',
      providerTransactionId: `TXN_${testPrefix}_A`,
      merchantOrderReference: `MO-${testPrefix}-txn-1`,
      amountCents: 1000,
      currency: 'EGP',
      paymentMethod: 'CARD',
      status: 'SUCCESS',
    };
    const docD2 = {
      ...docD1,
      _id: new ObjectId(),
      attemptId: `${testPrefix}-txn-2`,
      providerTransactionId: `TXN_${testPrefix}_B`,
      merchantOrderReference: `MO-${testPrefix}-txn-2`,
    };
    await coll.insertMany([docD1, docD2]);
    testIds.push(docD1._id, docD2._id);
    console.log('✓ [PASS] Distinct non-empty providerTransactionId values allowed.');

    // Test E: Duplicate valid providerTransactionId MUST be rejected with E11000
    const docE_duplicate = {
      ...docD1,
      _id: new ObjectId(),
      attemptId: `${testPrefix}-txn-duplicate`,
      merchantOrderReference: `MO-${testPrefix}-txn-dup`,
      providerTransactionId: `TXN_${testPrefix}_A`, // Duplicate!
    };

    let duplicateRejected = false;
    let errorCode: number | undefined;
    try {
      await coll.insertOne(docE_duplicate);
      testIds.push(docE_duplicate._id);
    } catch (err: any) {
      duplicateRejected = true;
      errorCode = err?.code;
    }

    if (!duplicateRejected || errorCode !== 11000) {
      throw new Error(`Expected E11000 duplicate key error, got duplicateRejected=${duplicateRejected}, code=${errorCode}`);
    }
    console.log('✓ [PASS] Duplicate providerTransactionId strictly rejected with E11000.');

    console.log('\n================================================================================');
    console.log('INDEX VERIFICATION COMPLETE: ALL 5 CRITERIA EMPIRICALLY CONFIRMED');
    console.log('================================================================================');
  } finally {
    console.log('Cleaning up test documents...');
    if (testIds.length > 0) {
      await coll.deleteMany({ _id: { $in: testIds } });
    }
    await client.close();
  }
}

runIndexVerification().catch(err => {
  console.error('Index verification failed:', err);
  process.exit(1);
});
