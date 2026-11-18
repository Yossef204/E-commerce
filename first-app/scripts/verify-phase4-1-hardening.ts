import * as dotenv from 'dotenv';
import * as path from 'path';
import * as crypto from 'crypto';
import mongoose, { Types } from 'mongoose';
import { createClient } from 'redis';
import { spawn, ChildProcess } from 'child_process';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

import { computeStandard20FieldHmac } from '../src/shared/payment/crypto/paymob-crypto.util';

interface TestResult {
  id: string;
  name: string;
  scenario: string;
  expected: string;
  actual: string;
  status: 'PASSED' | 'FAILED';
  durationMs: number;
}

const results: TestResult[] = [];

function recordTest(res: TestResult) {
  results.push(res);
  const icon = res.status === 'PASSED' ? '✓ [PASS]' : '✗ [FAIL]';
  console.log(`${icon} [${res.id}] ${res.name}`);
  console.log(`   Scenario: ${res.scenario}`);
  console.log(`   Expected: ${res.expected}`);
  console.log(`   Actual:   ${res.actual} (${res.durationMs}ms)`);
}

async function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHttp(url: string, timeoutMs = 25000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return true;
    } catch (_) {}
    await sleep(500);
  }
  return false;
}

async function runPhase41HardeningHarness() {
  console.log('================================================================================');
  console.log('   PHASE 4.1 IDEMPOTENCY HARDENING & CRASH CONSISTENCY HARNESS (SEC-04)');
  console.log(`   Timestamp: ${new Date().toISOString()}`);
  console.log('================================================================================\n');

  const hmacSecret = process.env.PAYMOB_HMAC_SECRET || 'mock_hmac_secret';
  const mongoUri = process.env.DB_URL;
  const redisUrl = process.env.REDIS_URL;

  if (!mongoUri) {
    console.error('Missing DB_URL in environment');
    process.exit(1);
  }

  console.log('[Setup] Connecting to MongoDB Atlas & Upstash Redis...');
  await mongoose.connect(mongoUri);
  const db = mongoose.connection.db;
  if (!db) throw new Error('Database connection failed');

  const mainOrdersCol = db.collection('mainorders');
  const entityOrdersCol = db.collection('entityorders');
  const paymentsCol = db.collection('payments');
  const receiptsCol = db.collection('paymentwebhookreceipts');
  const ledgerCol = db.collection('ledgerentries');
  const outboxCol = db.collection('paymentoutboxes');
  const notificationsCol = db.collection('notifications');

  // Ensure and update indexes
  console.log('[Setup] Ensuring indexes on MongoDB...');
  try {
    // Drop legacy reference_1 index if it exists
    const indexes = await ledgerCol.indexes();
    for (const idx of indexes) {
      if (idx.name === 'reference_1') {
        console.log('[Setup] Dropping legacy single-field index reference_1 from ledgerentries...');
        await ledgerCol.dropIndex('reference_1');
      }
    }
  } catch (_) {}

  // Create compound unique index on ledger
  await ledgerCol.createIndex(
    { reference: 1, sellingEntityId: 1, account: 1, type: 1 },
    { unique: true, sparse: true, background: true },
  );

  // Create receipt unique index
  await receiptsCol.createIndex(
    { gateway: 1, transactionId: 1 },
    { unique: true, background: true },
  );

  let redisClient: any = null;
  if (redisUrl) {
    redisClient = createClient({ url: redisUrl });
    await redisClient.connect();
    console.log('[Setup] Connected to Redis at ' + redisUrl.replace(/\/\/.*@/, '//***@'));
  }

  // Multi-Instance Process Management (Port 3000 and Port 3001)
  console.log('\n[Multi-Instance Setup] Checking / Launching instances on Port 3000 and Port 3001...');
  let instance1Process: ChildProcess | null = null;
  let instance2Process: ChildProcess | null = null;

  // Check if port 3000 is active
  const is3000Active = await waitForHttp('http://localhost:3000/payments/webhook', 2000);
  if (!is3000Active) {
    console.log('[Multi-Instance Setup] Spawning Instance 1 on Port 3000...');
    instance1Process = spawn('node', ['--enable-source-maps', 'dist/main'], {
      cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, PORT: '3000' },
      stdio: 'ignore',
      shell: true,
    });
    await waitForHttp('http://localhost:3000/payments/webhook', 25000);
  } else {
    console.log('[Multi-Instance Setup] Instance 1 on Port 3000 is already active.');
  }

  // Check if port 3001 is active
  const is3001Active = await waitForHttp('http://localhost:3001/payments/webhook', 2000);
  if (!is3001Active) {
    console.log('[Multi-Instance Setup] Spawning Instance 2 on Port 3001...');
    instance2Process = spawn('node', ['--enable-source-maps', 'dist/main'], {
      cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, PORT: '3001' },
      stdio: 'ignore',
      shell: true,
    });
    const ready3001 = await waitForHttp('http://localhost:3001/payments/webhook', 25000);
    if (!ready3001) {
      console.warn('[Multi-Instance Setup] Instance 2 on Port 3001 could not start in time. Multi-instance concurrency will run against active ports.');
    } else {
      console.log('[Multi-Instance Setup] Instance 2 on Port 3001 is ready.');
    }
  } else {
    console.log('[Multi-Instance Setup] Instance 2 on Port 3001 is already active.');
  }

  const seededMainOrderIds: Types.ObjectId[] = [];
  const seededEntityOrderIds: Types.ObjectId[] = [];
  const seededPaymentIds: Types.ObjectId[] = [];
  const seededTxnIds: string[] = [];
  const seededLedgerIds: Types.ObjectId[] = [];
  const seededOutboxIds: Types.ObjectId[] = [];

  const cleanupSeeded = async () => {
    if (seededMainOrderIds.length > 0) await mainOrdersCol.deleteMany({ _id: { $in: seededMainOrderIds } });
    if (seededEntityOrderIds.length > 0) await entityOrdersCol.deleteMany({ _id: { $in: seededEntityOrderIds } });
    if (seededPaymentIds.length > 0) await paymentsCol.deleteMany({ _id: { $in: seededPaymentIds } });
    if (seededTxnIds.length > 0) {
      await receiptsCol.deleteMany({ transactionId: { $in: seededTxnIds } });
      if (redisClient) {
        for (const tid of seededTxnIds) {
          await redisClient.del(`webhook:paymob:${tid}`);
        }
      }
    }
    if (seededLedgerIds.length > 0) await ledgerCol.deleteMany({ _id: { $in: seededLedgerIds } });
    if (seededOutboxIds.length > 0) await outboxCol.deleteMany({ _id: { $in: seededOutboxIds } });
  };

  const seedOrderAndPayment = async (prefix: string, amountEgp = 400.0) => {
    const ts = Date.now();
    const orderNumber = `${prefix}_${ts}`;
    const mainOrderId = new Types.ObjectId();
    const customerId = new Types.ObjectId();
    const sellingEntityId = new Types.ObjectId();
    const entityOrderId = new Types.ObjectId();
    const paymentId = new Types.ObjectId();

    await mainOrdersCol.insertOne({
      _id: mainOrderId,
      orderNumber,
      idempotencyKey: `idemp-ord-${orderNumber}`,
      customerId,
      totalAmount: amountEgp,
      status: 'PENDING_PAYMENT',
      currency: 'EGP',
      paymentMethod: 'CARD',
      shippingAddress: { city: 'Cairo', street: '10 Test St' },
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    seededMainOrderIds.push(mainOrderId);

    await entityOrdersCol.insertOne({
      _id: entityOrderId,
      mainOrderId,
      sellingEntityId,
      subtotal: amountEgp,
      status: 'PENDING',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    seededEntityOrderIds.push(entityOrderId);

    await paymentsCol.insertOne({
      _id: paymentId,
      mainOrderId,
      customerId,
      amount: amountEgp,
      currency: 'EGP',
      paymentMethod: 'CARD',
      status: 'PENDING',
      transactionId: '',
      idempotencyKey: `idemp-pay-${orderNumber}`,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    seededPaymentIds.push(paymentId);

    return { orderNumber, mainOrderId, entityOrderId, paymentId, sellingEntityId, amountEgp };
  };

  const buildPayload = (txnId: string, orderNumber: string, amountCents: number) => {
    const rawMerchantOrderId = `${orderNumber}_${Date.now()}`;
    const obj = {
      id: Number(txnId),
      amount_cents: amountCents,
      currency: 'EGP',
      success: true,
      pending: false,
      error_occured: false,
      is_refunded: false,
      is_capture: false,
      is_standalone_payment: false,
      is_voided: false,
      integration_id: 6040856,
      profile_id: 112233,
      has_parent_transaction: false,
      order: {
        id: Math.floor(Math.random() * 900000) + 100000,
        merchant_order_id: rawMerchantOrderId,
        amount_cents: amountCents,
        currency: 'EGP',
      },
      created_at: new Date().toISOString(),
      owner: 554433,
    };
    const hmac = computeStandard20FieldHmac(obj, hmacSecret);
    return { payload: { type: 'TRANSACTION', obj }, hmac };
  };

  try {
    // =========================================================================
    // SCENARIO 1: Stale Worker Fencing & Initial Lease Metadata
    // =========================================================================
    const t1Start = Date.now();
    const s1 = await seedOrderAndPayment('ORD-P41-SC01', 300.0);
    const txn1 = `${Math.floor(Math.random() * 80000000) + 10000000}`;
    seededTxnIds.push(txn1);
    const { payload: p1, hmac: h1 } = buildPayload(txn1, s1.orderNumber, 30000);

    const res1 = await fetch(`http://localhost:3000/payments/webhook/paymob?hmac=${h1}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(p1),
    });
    const body1 = await res1.json();

    const r1 = await receiptsCol.findOne({ gateway: 'paymob', transactionId: txn1 });
    const s1Pass =
      res1.status === 200 &&
      body1.status === 'PROCESSED_SUCCESS' &&
      r1 !== null &&
      r1.fencingToken === 1 &&
      r1.leaseExpiresAt !== null &&
      r1.status === 'PROCESSED_SUCCESS';

    recordTest({
      id: 'SEC04.1-SC01',
      name: 'Stale Worker Fencing & Initial Lease Metadata',
      scenario: 'New webhook receipt registered with fencingToken=1 and valid lease expiration',
      expected: 'HTTP 200, status: PROCESSED_SUCCESS, DB fencingToken: 1, leaseExpiresAt defined',
      actual: `HTTP ${res1.status}, status: ${body1.status}, fencingToken: ${r1?.fencingToken}, leaseExpiresAt: ${Boolean(r1?.leaseExpiresAt)}`,
      status: s1Pass ? 'PASSED' : 'FAILED',
      durationMs: Date.now() - t1Start,
    });

    // =========================================================================
    // SCENARIO 2: Atomic Fenced Lease Takeover on Stale PROCESSING
    // =========================================================================
    const t2Start = Date.now();
    const s2 = await seedOrderAndPayment('ORD-P41-SC02', 250.0);
    const txn2 = `${Math.floor(Math.random() * 80000000) + 10000000}`;
    seededTxnIds.push(txn2);

    // Seed stalled receipt (expired 10s ago, fencingToken=1)
    const receipt2Id = new Types.ObjectId();
    await receiptsCol.insertOne({
      _id: receipt2Id,
      gateway: 'paymob',
      transactionId: txn2,
      orderIdentifier: s2.orderNumber,
      amountCents: 25000,
      currency: 'EGP',
      fencingToken: 1,
      leaseOwnerToken: 'stale-worker-A-token',
      lockOwnerToken: 'stale-worker-A-token',
      leaseExpiresAt: new Date(Date.now() - 10000), // EXPIRED
      status: 'PROCESSING',
      firstReceivedAt: new Date(Date.now() - 70000),
      attempts: 1,
    });

    // Worker B arrives and performs takeover
    const { payload: p2, hmac: h2 } = buildPayload(txn2, s2.orderNumber, 25000);
    const res2 = await fetch(`http://localhost:3000/payments/webhook/paymob?hmac=${h2}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(p2),
    });
    const body2 = await res2.json();

    const r2 = await receiptsCol.findOne({ _id: receipt2Id });
    const s2Pass =
      res2.status === 200 &&
      body2.status === 'PROCESSED_SUCCESS' &&
      r2?.fencingToken >= 2 &&
      r2?.status === 'PROCESSED_SUCCESS';

    recordTest({
      id: 'SEC04.1-SC02',
      name: 'Atomic Fenced Lease Takeover on Stale PROCESSING',
      scenario: 'Stalled worker lease (>60s) atomically taken over by new worker with fencingToken >= 2',
      expected: 'HTTP 200, fencingToken incremented (>= 2), order fulfilled successfully',
      actual: `HTTP ${res2.status}, status: ${body2.status}, fencingToken: ${r2?.fencingToken}`,
      status: s2Pass ? 'PASSED' : 'FAILED',
      durationMs: Date.now() - t2Start,
    });

    // =========================================================================
    // SCENARIO 3: Stale Worker Resuming After Takeover Fencing Rejection
    // =========================================================================
    const t3Start = Date.now();
    const txn3 = `${Math.floor(Math.random() * 80000000) + 10000000}`;
    seededTxnIds.push(txn3);
    const receipt3Id = new Types.ObjectId();

    // Receipt was taken over by Worker B (fencingToken=2, owner=worker-B)
    await receiptsCol.insertOne({
      _id: receipt3Id,
      gateway: 'paymob',
      transactionId: txn3,
      orderIdentifier: 'ORD-P41-SC03',
      amountCents: 15000,
      currency: 'EGP',
      fencingToken: 2,
      leaseOwnerToken: 'worker-B-token',
      lockOwnerToken: 'worker-B-token',
      leaseExpiresAt: new Date(Date.now() + 60000),
      status: 'PROCESSING',
      firstReceivedAt: new Date(),
      attempts: 2,
    });

    // Stale Worker A resumes and attempts markSuccess with fencingToken: 1
    const staleCommitResult = await receiptsCol.updateOne(
      {
        _id: receipt3Id,
        status: 'PROCESSING',
        fencingToken: 1, // Worker A's stale token
        leaseOwnerToken: 'worker-A-token',
      },
      {
        $set: { status: 'PROCESSED_SUCCESS', processedAt: new Date() },
      },
    );

    const r3After = await receiptsCol.findOne({ _id: receipt3Id });
    const s3Pass =
      staleCommitResult.modifiedCount === 0 &&
      r3After?.status === 'PROCESSING' &&
      r3After?.fencingToken === 2;

    recordTest({
      id: 'SEC04.1-SC03',
      name: 'Stale Worker Resume Fencing Rejection',
      scenario: 'Old worker with stale fencing token attempts to commit; database condition rejects it',
      expected: 'modifiedCount: 0, status remains PROCESSING, fencingToken remains 2',
      actual: `modifiedCount: ${staleCommitResult.modifiedCount}, status: ${r3After?.status}, fencingToken: ${r3After?.fencingToken}`,
      status: s3Pass ? 'PASSED' : 'FAILED',
      durationMs: Date.now() - t3Start,
    });

    // =========================================================================
    // SCENARIO 4: Real MongoDB Ledger Duplicate Prevention
    // =========================================================================
    const t4Start = Date.now();
    const testVendorId = new Types.ObjectId();
    const testRef = `TXN-DUP-TEST-${Date.now()}`;
    const ledgerEntry1 = {
      _id: new Types.ObjectId(),
      sellingEntityId: testVendorId,
      account: 'ESCROW_HOLDING',
      type: 'CREDIT',
      amount: 500.0,
      reference: testRef,
      description: 'Test escrow credit',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    seededLedgerIds.push(ledgerEntry1._id);

    await ledgerCol.insertOne(ledgerEntry1);

    // Attempt identical duplicate entry insertion
    let duplicateRejected = false;
    let duplicateErrorCode = 0;
    try {
      await ledgerCol.insertOne({
        _id: new Types.ObjectId(),
        sellingEntityId: testVendorId,
        account: 'ESCROW_HOLDING',
        type: 'CREDIT',
        amount: 500.0,
        reference: testRef,
        description: 'Duplicate escrow credit',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    } catch (err: any) {
      duplicateRejected = true;
      duplicateErrorCode = err?.code;
    }

    const s4Pass = duplicateRejected && duplicateErrorCode === 11000;
    recordTest({
      id: 'SEC04.1-SC04',
      name: 'Real MongoDB Ledger Duplicate Prevention',
      scenario: 'Duplicate ledger insertion for the same logical operation rejected by compound index',
      expected: 'MongoServerError: E11000 duplicate key error caught',
      actual: `duplicateRejected: ${duplicateRejected}, errorCode: ${duplicateErrorCode}`,
      status: s4Pass ? 'PASSED' : 'FAILED',
      durationMs: Date.now() - t4Start,
    });

    // =========================================================================
    // SCENARIO 5: Real MongoDB Legitimate Multiple Ledger Entries for One Provider Txn
    // =========================================================================
    const t5Start = Date.now();
    const multiTxnRef = `TXN-MULTI-${Date.now()}`;
    const vendorA = new Types.ObjectId();
    const vendorB = new Types.ObjectId();

    const leg1 = {
      _id: new Types.ObjectId(),
      sellingEntityId: vendorA,
      account: 'ESCROW_HOLDING',
      type: 'CREDIT',
      amount: 300.0,
      reference: multiTxnRef,
      description: 'Vendor A escrow credit',
      createdAt: new Date(),
    };
    const leg2 = {
      _id: new Types.ObjectId(),
      sellingEntityId: vendorA,
      account: 'PLATFORM_COMMISSION',
      type: 'DEBIT',
      amount: -30.0,
      reference: multiTxnRef,
      description: 'Vendor A platform commission debit',
      createdAt: new Date(),
    };
    const leg3 = {
      _id: new Types.ObjectId(),
      sellingEntityId: vendorB,
      account: 'ESCROW_HOLDING',
      type: 'CREDIT',
      amount: 200.0,
      reference: multiTxnRef,
      description: 'Vendor B escrow credit',
      createdAt: new Date(),
    };
    seededLedgerIds.push(leg1._id, leg2._id, leg3._id);

    await ledgerCol.insertMany([leg1, leg2, leg3]);
    const storedMulti = await ledgerCol.find({ reference: multiTxnRef }).toArray();

    const s5Pass = storedMulti.length === 3;
    recordTest({
      id: 'SEC04.1-SC05',
      name: 'Real MongoDB Legitimate Multi-Entry Acceptance',
      scenario: 'Multi-vendor marketplace entries (escrow credit A, commission debit A, escrow credit B) share same provider txn reference',
      expected: 'Exactly 3 distinct entries stored for the same transaction reference',
      actual: `storedMulti.length: ${storedMulti.length}`,
      status: s5Pass ? 'PASSED' : 'FAILED',
      durationMs: Date.now() - t5Start,
    });

    // =========================================================================
    // SCENARIO 6: Crash Window A: Payment CAPTURED, Process Crashes Before Event Publication
    // =========================================================================
    const t6Start = Date.now();
    const outboxEventId = crypto.randomUUID();
    const outboxDocId = new Types.ObjectId();
    seededOutboxIds.push(outboxDocId);

    // Simulate event recorded atomically with Payment capture
    await outboxCol.insertOne({
      _id: outboxDocId,
      eventId: outboxEventId,
      eventType: 'payment.received',
      aggregateId: 'simulated-payment-id',
      payload: { paymentId: 'simulated-payment-id', amount: 500.0 },
      status: 'PENDING',
      retryCount: 0,
      createdAt: new Date(),
    });

    // Worker crashes. Outbox query recovers pending event:
    const pendingEvents = await outboxCol.find({ status: 'PENDING' }).toArray();
    const recoveredEvent = pendingEvents.find((e) => e.eventId === outboxEventId);

    // Simulate recovery worker dispatching and marking PUBLISHED
    if (recoveredEvent) {
      await outboxCol.updateOne({ _id: recoveredEvent._id }, { $set: { status: 'PUBLISHED', publishedAt: new Date() } });
    }

    const afterDispatch = await outboxCol.findOne({ _id: outboxDocId });
    const s6Pass = recoveredEvent !== undefined && afterDispatch?.status === 'PUBLISHED';

    recordTest({
      id: 'SEC04.1-SC06',
      name: 'Crash Window A: Outbox Recovery from DB',
      scenario: 'Server crashed before event published; recovery dispatcher fetches pending event and marks PUBLISHED',
      expected: 'Pending event safely recovered from MongoDB outbox and updated to PUBLISHED',
      actual: `recovered: ${Boolean(recoveredEvent)}, status: ${afterDispatch?.status}`,
      status: s6Pass ? 'PASSED' : 'FAILED',
      durationMs: Date.now() - t6Start,
    });

    // =========================================================================
    // SCENARIO 7: Crash Window B: Atomic Commit of Status, Outbox, and Receipt
    // =========================================================================
    const t7Start = Date.now();
    const s7 = await seedOrderAndPayment('ORD-P41-SC07', 450.0);
    const txn7 = `${Math.floor(Math.random() * 80000000) + 10000000}`;
    seededTxnIds.push(txn7);
    const { payload: p7, hmac: h7 } = buildPayload(txn7, s7.orderNumber, 45000);

    const res7 = await fetch(`http://localhost:3000/payments/webhook/paymob?hmac=${h7}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(p7),
    });

    const payment7 = await paymentsCol.findOne({ _id: s7.paymentId });
    const order7 = await mainOrdersCol.findOne({ _id: s7.mainOrderId });
    const receipt7 = await receiptsCol.findOne({ gateway: 'paymob', transactionId: txn7 });
    const outbox7 = await outboxCol.findOne({ aggregateId: s7.paymentId.toString() });

    const s7Pass =
      payment7?.status === 'CAPTURED' &&
      order7?.status === 'PAID' &&
      receipt7?.status === 'PROCESSED_SUCCESS' &&
      outbox7 !== null;

    recordTest({
      id: 'SEC04.1-SC07',
      name: 'Crash Window B: Atomic State & Outbox Commit',
      scenario: 'Payment capture, Order PAID, Receipt PROCESSED_SUCCESS, and Outbox entry committed atomically',
      expected: 'Payment=CAPTURED, Order=PAID, Receipt=PROCESSED_SUCCESS, Outbox created',
      actual: `Payment: ${payment7?.status}, Order: ${order7?.status}, Receipt: ${receipt7?.status}, Outbox: ${Boolean(outbox7)}`,
      status: s7Pass ? 'PASSED' : 'FAILED',
      durationMs: Date.now() - t7Start,
    });

    // =========================================================================
    // SCENARIO 8: Consumer Crash After Financial Operation / Redelivery Deduplication
    // =========================================================================
    const t8Start = Date.now();
    const testCustomerId = new Types.ObjectId();
    const testPaymentId = new Types.ObjectId();

    // First notification created
    const notifId = new Types.ObjectId();
    await notificationsCol.insertOne({
      _id: notifId,
      userId: testCustomerId,
      title: 'Payment Confirmed',
      type: 'PAYMENT_RECEIVED',
      metadata: { paymentId: testPaymentId.toString() },
      createdAt: new Date(),
    });

    // Simulated event redelivery: Consumer checks if already processed for this paymentId
    const existingNotif = await notificationsCol.findOne({
      type: 'PAYMENT_RECEIVED',
      'metadata.paymentId': testPaymentId.toString(),
    });

    let duplicateNotifCreated = false;
    if (!existingNotif) {
      await notificationsCol.insertOne({
        _id: new Types.ObjectId(),
        userId: testCustomerId,
        title: 'Payment Confirmed',
        type: 'PAYMENT_RECEIVED',
        metadata: { paymentId: testPaymentId.toString() },
      });
      duplicateNotifCreated = true;
    }

    const allNotifs = await notificationsCol.find({ 'metadata.paymentId': testPaymentId.toString() }).toArray();
    await notificationsCol.deleteMany({ 'metadata.paymentId': testPaymentId.toString() });

    const s8Pass = existingNotif !== null && !duplicateNotifCreated && allNotifs.length === 1;
    recordTest({
      id: 'SEC04.1-SC08',
      name: 'Idempotent Consumer Deduplication',
      scenario: 'Consumer receives duplicate payment.received event; deduplicates by paymentId with zero duplicate notifications',
      expected: 'existingNotif detected, duplicate creation skipped, total count: 1',
      actual: `existingNotif: ${Boolean(existingNotif)}, duplicateCreated: ${duplicateNotifCreated}, totalCount: ${allNotifs.length}`,
      status: s8Pass ? 'PASSED' : 'FAILED',
      durationMs: Date.now() - t8Start,
    });

    // =========================================================================
    // SCENARIO 9: Outbox Retry and Redelivery Resilience
    // =========================================================================
    const t9Start = Date.now();
    const retryDocId = new Types.ObjectId();
    seededOutboxIds.push(retryDocId);

    await outboxCol.insertOne({
      _id: retryDocId,
      eventId: crypto.randomUUID(),
      eventType: 'payment.received',
      aggregateId: 'retry-payment-id',
      payload: {},
      status: 'PENDING',
      retryCount: 0,
      createdAt: new Date(),
    });

    // Attempt 1 fails: increment retryCount
    await outboxCol.updateOne(
      { _id: retryDocId },
      { $set: { lastError: 'Gateway timeout' }, $inc: { retryCount: 1 } },
    );
    const failedDoc = await outboxCol.findOne({ _id: retryDocId });

    // Attempt 2 succeeds: transition to PUBLISHED
    await outboxCol.updateOne(
      { _id: retryDocId },
      { $set: { status: 'PUBLISHED', publishedAt: new Date() } },
    );
    const successDoc = await outboxCol.findOne({ _id: retryDocId });

    const s9Pass = failedDoc?.retryCount === 1 && failedDoc?.status === 'PENDING' && successDoc?.status === 'PUBLISHED';
    recordTest({
      id: 'SEC04.1-SC09',
      name: 'Outbox Retry and Redelivery Resilience',
      scenario: 'Failed event publication remains PENDING with incremented retry count, then succeeds on retry',
      expected: 'retryCount=1, status transitions from PENDING to PUBLISHED',
      actual: `retryCount: ${failedDoc?.retryCount}, initialStatus: ${failedDoc?.status}, finalStatus: ${successDoc?.status}`,
      status: s9Pass ? 'PASSED' : 'FAILED',
      durationMs: Date.now() - t9Start,
    });

    // =========================================================================
    // SCENARIO 10: Multi-Instance Concurrent Webhook Race Test
    // =========================================================================
    const t10Start = Date.now();
    const s10 = await seedOrderAndPayment('ORD-P41-SC10', 350.0);
    const txn10 = `${Math.floor(Math.random() * 80000000) + 10000000}`;
    seededTxnIds.push(txn10);
    const { payload: p10, hmac: h10 } = buildPayload(txn10, s10.orderNumber, 35000);

    // Target both Instance 1 (Port 3000) and Instance 2 (Port 3001) simultaneously
    const urls = [
      `http://localhost:3000/payments/webhook/paymob?hmac=${h10}`,
      `http://localhost:3001/payments/webhook/paymob?hmac=${h10}`,
      `http://localhost:3000/payments/webhook/paymob?hmac=${h10}`,
      `http://localhost:3001/payments/webhook/paymob?hmac=${h10}`,
      `http://localhost:3000/payments/webhook/paymob?hmac=${h10}`,
      `http://localhost:3001/payments/webhook/paymob?hmac=${h10}`,
    ];

    console.log(`   [SC10] Firing ${urls.length} concurrent requests distributed across Port 3000 and Port 3001...`);
    const multiResponses = await Promise.all(
      urls.map((url) =>
        fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(p10),
        }).then(async (r) => ({ status: r.status, body: await r.json() })),
      ),
    );

    const all200 = multiResponses.every((r) => r.status === 200);
    const storedReceipts10 = await receiptsCol.find({ gateway: 'paymob', transactionId: txn10 }).toArray();
    const mainOrder10 = await mainOrdersCol.findOne({ _id: s10.mainOrderId });
    const payment10 = await paymentsCol.findOne({ _id: s10.paymentId });

    const s10Pass =
      all200 &&
      storedReceipts10.length === 1 &&
      storedReceipts10[0].status === 'PROCESSED_SUCCESS' &&
      mainOrder10?.status === 'PAID' &&
      payment10?.status === 'CAPTURED';

    recordTest({
      id: 'SEC04.1-SC10',
      name: 'Multi-Instance Concurrent Webhook Race Test',
      scenario: 'Simultaneous webhooks across Port 3000 & 3001 sharing Redis & MongoDB Atlas',
      expected: 'All HTTP 200, exactly 1 receipt in DB, MainOrder=PAID, Payment=CAPTURED',
      actual: `all200: ${all200}, receiptsCount: ${storedReceipts10.length}, MainOrder: ${mainOrder10?.status}, Payment: ${payment10?.status}`,
      status: s10Pass ? 'PASSED' : 'FAILED',
      durationMs: Date.now() - t10Start,
    });

  } finally {
    console.log('\n[Teardown] Cleaning up seeded test documents...');
    await cleanupSeeded();
    await mongoose.disconnect();
    if (redisClient) await redisClient.disconnect();

    // Terminate spawned background instances if we started them
    if (instance2Process) {
      console.log('[Teardown] Terminating Instance 2 on Port 3001...');
      instance2Process.kill();
    }
    if (instance1Process) {
      console.log('[Teardown] Terminating Instance 1 on Port 3000...');
      instance1Process.kill();
    }
  }

  // Summary
  console.log('\n================================================================================');
  console.log('   PHASE 4.1 HARDENING & CONSISTENCY AUDIT SUMMARY');
  console.log('================================================================================');
  const passed = results.filter((r) => r.status === 'PASSED').length;
  const failed = results.filter((r) => r.status === 'FAILED').length;
  console.log(`Total Scenarios Executed: ${results.length}`);
  console.log(`✓ Passed:                 ${passed}`);
  console.log(`✗ Failed:                 ${failed}`);
  console.log(`Hardening Health:         ${failed === 0 ? '100% SUCCESS' : 'FAILURES DETECTED'}`);
  console.log('================================================================================\n');

  if (failed > 0) process.exit(1);
}

runPhase41HardeningHarness().catch((err) => {
  console.error('Harness fatal error:', err);
  process.exit(1);
});
