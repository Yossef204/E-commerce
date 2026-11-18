import * as dotenv from 'dotenv';
import * as path from 'path';
import * as crypto from 'crypto';
import * as jwt from 'jsonwebtoken';
import mongoose, { Types } from 'mongoose';
import { createClient } from 'redis';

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

async function runPhase4Verification() {
  console.log('================================================================================');
  console.log('   PHASE 4 DISTRIBUTED IDEMPOTENCY & REPLAY PROTECTION (SEC-04)');
  console.log(`   Timestamp: ${new Date().toISOString()}`);
  console.log('================================================================================\n');

  const hmacSecret =
    process.env.PAYMOB_HMAC_SECRET || process.env.PAYMOB_HMAC || 'mock_hmac_secret';
  const mongoUri = process.env.DB_URL;
  const redisUrl = process.env.REDIS_URL;

  if (!mongoUri) {
    console.error('Missing DB_URL in environment');
    process.exit(1);
  }

  console.log('[Setup] Connecting to MongoDB and Redis to test real distributed state...');
  await mongoose.connect(mongoUri);
  const db = mongoose.connection.db;
  if (!db) {
    throw new Error('Database connection failed');
  }

  const mainOrdersCol = db.collection('mainorders');
  const entityOrdersCol = db.collection('entityorders');
  const paymentsCol = db.collection('payments');
  const receiptsCol = db.collection('paymentwebhookreceipts');
  const ledgerCol = db.collection('ledgerentries');
  const paymentAttemptsCol = db.collection('paymentattempts');

  // Direct Redis client for testing atomic lock primitives
  let redisClient: any = null;
  if (redisUrl) {
    redisClient = createClient({ url: redisUrl });
    await redisClient.connect();
    console.log('[Setup] Connected to Redis at ' + redisUrl.replace(/\/\/.*@/, '//***@'));
  } else {
    console.warn('[Setup] REDIS_URL not configured. Direct Redis test will be skipped.');
  }

  const seededMainOrderIds: Types.ObjectId[] = [];
  const seededEntityOrderIds: Types.ObjectId[] = [];
  const seededPaymentIds: Types.ObjectId[] = [];
  const seededPaymentAttemptIds: Types.ObjectId[] = [];
  const seededTxnIds: string[] = [];

  const cleanupSeeded = async () => {
    if (seededMainOrderIds.length > 0) {
      await mainOrdersCol.deleteMany({ _id: { $in: seededMainOrderIds } });
    }
    if (seededEntityOrderIds.length > 0) {
      await entityOrdersCol.deleteMany({ _id: { $in: seededEntityOrderIds } });
    }
    if (seededPaymentIds.length > 0) {
      await paymentsCol.deleteMany({ _id: { $in: seededPaymentIds } });
    }
    if (seededPaymentAttemptIds.length > 0) {
      await paymentAttemptsCol.deleteMany({ _id: { $in: seededPaymentAttemptIds } });
    }
    if (seededTxnIds.length > 0) {
      await receiptsCol.deleteMany({ transactionId: { $in: seededTxnIds } });
    }
  };

  const seedOrderAndPayment = async (
    prefix: string,
    totalAmountEgp = 350.0,
    paymentStatus = 'PENDING',
  ) => {
    const timestamp = Date.now();
    const orderNumber = `${prefix}_${timestamp}`;
    const mainOrderId = new Types.ObjectId();
    const customerId = new Types.ObjectId();
    const sellingEntityId = new Types.ObjectId();
    const entityOrderId = new Types.ObjectId();
    const paymentId = new Types.ObjectId();

    await mainOrdersCol.insertOne({
      _id: mainOrderId,
      orderNumber,
      customerId,
      totalAmount: totalAmountEgp,
      status: 'PENDING_PAYMENT',
      currency: 'EGP',
      paymentMethod: 'CARD',
      idempotencyKey: `main-${orderNumber}`,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    seededMainOrderIds.push(mainOrderId);

    await entityOrdersCol.insertOne({
      _id: entityOrderId,
      mainOrderId,
      sellingEntityId,
      subtotal: totalAmountEgp,
      status: 'PENDING',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    seededEntityOrderIds.push(entityOrderId);

    await paymentsCol.insertOne({
      _id: paymentId,
      mainOrderId,
      customerId,
      amount: totalAmountEgp,
      currency: 'EGP',
      paymentMethod: 'CARD',
      status: paymentStatus,
      transactionId: '',
      idempotencyKey: `pay-${orderNumber}`,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    seededPaymentIds.push(paymentId);

    return {
      mainOrderId,
      orderNumber,
      customerId,
      sellingEntityId,
      entityOrderId,
      paymentId,
      totalAmountEgp,
    };
  };

  const createPaymobPayload = (
    txnId: number,
    orderNumber: string,
    amountCents: number,
    overrides: Record<string, any> = {},
  ) => {
    const obj = {
      id: txnId,
      pending: false,
      amount_cents: amountCents,
      success: true,
      is_auth: false,
      is_capture: false,
      is_standalone_payment: true,
      is_voided: false,
      is_refunded: false,
      is_3d_secure: true,
      integration_id: 6040856,
      profile_id: 99999,
      has_parent_transaction: false,
      order: {
        id: 999000 + Math.floor(Math.random() * 10000),
        created_at: new Date().toISOString(),
        delivery_needed: false,
        merchant_order_id: `${orderNumber}_${Date.now()}`,
        collector: null,
        amount_cents: amountCents,
        shipping_data: null,
        currency: 'EGP',
        is_payment_locked: false,
        is_return: false,
        is_cancel: false,
        is_returned: false,
        is_canceled: false,
        merchant_staff_tag: null,
        updated_at: new Date().toISOString(),
        items: [],
      },
      created_at: new Date().toISOString(),
      currency: 'EGP',
      source_data: {
        pan: '2346',
        sub_type: 'MasterCard',
        type: 'card',
      },
      data: {
        message: 'Approved',
      },
      error_occured: false,
      owner: 12345,
      ...overrides,
    };

    return {
      type: 'TRANSACTION',
      obj,
    };
  };

  const baseUrl = 'http://localhost:3000';

  try {
    // =========================================================================
    // SCENARIO 1: ATOMIC REDIS LOCK PRIMITIVES & SAFE RELEASE
    // =========================================================================
    if (redisClient) {
      const t0 = Date.now();
      const testKey = `lock:verify:sec04:${Date.now()}`;
      const tokenA = 'owner_worker_A_' + crypto.randomUUID();
      const tokenB = 'owner_worker_B_' + crypto.randomUUID();

      // Worker A acquires
      const acqA = await redisClient.set(testKey, tokenA, { NX: true, EX: 10 });
      // Worker B attempts to acquire same key
      const acqB = await redisClient.set(testKey, tokenB, { NX: true, EX: 10 });

      // Worker B attempts unauthorized release of Worker A's lock
      const LUA_RELEASE = `
        if redis.call("get", KEYS[1]) == ARGV[1] then
          return redis.call("del", KEYS[1])
        else
          return 0
        end
      `;
      const unauthorizedDel = await redisClient.eval(LUA_RELEASE, {
        keys: [testKey],
        arguments: [tokenB],
      });

      // Legitimate release by Worker A
      const authorizedDel = await redisClient.eval(LUA_RELEASE, {
        keys: [testKey],
        arguments: [tokenA],
      });

      const passed =
        acqA === 'OK' &&
        acqB === null &&
        Number(unauthorizedDel) === 0 &&
        Number(authorizedDel) === 1;

      recordTest({
        id: 'SEC04-SC01',
        name: 'Atomic Redis Lock & Safe Lua Release Verification',
        scenario: 'Worker A acquires SET NX EX; Worker B cannot acquire; Worker B cannot release Worker A lock; Worker A releases',
        expected: 'acqA=OK, acqB=null, unauthorizedDel=0, authorizedDel=1',
        actual: `acqA=${acqA}, acqB=${acqB}, unauthorizedDel=${unauthorizedDel}, authorizedDel=${authorizedDel}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - t0,
      });
    }

    // =========================================================================
    // SCENARIO 2: TWO CONCURRENT WEBHOOKS FOR SAME TRANSACTION
    // =========================================================================
    {
      const t0 = Date.now();
      const seed = await seedOrderAndPayment('SEC04_2CONC', 180.0);
      const txnId = 7402001;
      seededTxnIds.push(String(txnId));

      const payload = createPaymobPayload(txnId, seed.orderNumber, 18000);
      const hmac = computeStandard20FieldHmac(payload.obj, hmacSecret);

      // Fire 2 concurrent HTTP POST requests simultaneously via Promise.all
      const [res1, res2] = await Promise.all([
        fetch(`${baseUrl}/payments/webhook/paymob?hmac=${hmac}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }),
        fetch(`${baseUrl}/payments/webhook/paymob?hmac=${hmac}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }),
      ]);

      const data1 = await res1.json();
      const data2 = await res2.json();

      // Check DB State
      const updatedPayment = await paymentsCol.findOne({ mainOrderId: seed.mainOrderId });
      const updatedOrder = await mainOrdersCol.findOne({ _id: seed.mainOrderId });
      const updatedEntityOrder = await entityOrdersCol.findOne({ mainOrderId: seed.mainOrderId });
      const receiptCount = await receiptsCol.countDocuments({ gateway: 'paymob', transactionId: String(txnId) });

      const passed =
        res1.ok &&
        res2.ok &&
        updatedPayment?.status === 'CAPTURED' &&
        updatedOrder?.status === 'PAID' &&
        updatedEntityOrder?.status === 'CONFIRMED' &&
        receiptCount === 1 &&
        (data1.isDuplicate === true || data2.isDuplicate === true);

      recordTest({
        id: 'SEC04-SC02',
        name: 'Two Concurrent Webhooks Race Protection',
        scenario: '2 concurrent identical webhooks arrive in parallel via Promise.all',
        expected: 'Both HTTP 200, exactly 1 capture, exactly 1 DB receipt, MainOrder=PAID, 1 duplicate flag',
        actual: `HTTP ${res1.status}/${res2.status}, Payment=${updatedPayment?.status}, Order=${updatedOrder?.status}, Receipts=${receiptCount}, DuplicateCaptured=${data1.isDuplicate || data2.isDuplicate}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - t0,
      });
    }

    // =========================================================================
    // SCENARIO 3: FIVE CONCURRENT WEBHOOKS RACE PROTECTION
    // =========================================================================
    {
      const t0 = Date.now();
      const seed = await seedOrderAndPayment('SEC04_5CONC', 290.0);
      const txnId = 7405001;
      seededTxnIds.push(String(txnId));

      const payload = createPaymobPayload(txnId, seed.orderNumber, 29000);
      const hmac = computeStandard20FieldHmac(payload.obj, hmacSecret);

      // Fire 5 concurrent requests simultaneously
      const responses = await Promise.all(
        Array.from({ length: 5 }, () =>
          fetch(`${baseUrl}/payments/webhook/paymob?hmac=${hmac}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          }),
        ),
      );

      const jsonResponses = await Promise.all(responses.map((r) => r.json()));
      const allOk = responses.every((r) => r.ok);

      const updatedPayment = await paymentsCol.findOne({ mainOrderId: seed.mainOrderId });
      const updatedOrder = await mainOrdersCol.findOne({ _id: seed.mainOrderId });
      const receiptCount = await receiptsCol.countDocuments({ gateway: 'paymob', transactionId: String(txnId) });

      const duplicates = jsonResponses.filter((d) => d.isDuplicate === true || d.status === 'PROCESSED_SUCCESS');

      const passed =
        allOk &&
        updatedPayment?.status === 'CAPTURED' &&
        updatedOrder?.status === 'PAID' &&
        receiptCount === 1 &&
        duplicates.length === 5;

      recordTest({
        id: 'SEC04-SC03',
        name: 'Five Concurrent Webhooks Spike Defense',
        scenario: '5 parallel HTTP POST requests hitting webhook handler simultaneously',
        expected: 'All 5 return HTTP 200, exactly 1 fulfillment, exactly 1 receipt in DB, MainOrder=PAID',
        actual: `AllOk=${allOk}, Payment=${updatedPayment?.status}, Order=${updatedOrder?.status}, Receipts=${receiptCount}, ProcessedOrDuplicate=${duplicates.length}/5`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - t0,
      });
    }

    // =========================================================================
    // SCENARIO 4: TEN CONCURRENT WEBHOOKS STRESS TEST
    // =========================================================================
    {
      const t0 = Date.now();
      const seed = await seedOrderAndPayment('SEC04_10CONC', 420.0);
      const txnId = 7410001;
      seededTxnIds.push(String(txnId));

      const payload = createPaymobPayload(txnId, seed.orderNumber, 42000);
      const hmac = computeStandard20FieldHmac(payload.obj, hmacSecret);

      // Fire 10 parallel requests
      const responses = await Promise.all(
        Array.from({ length: 10 }, () =>
          fetch(`${baseUrl}/payments/webhook/paymob?hmac=${hmac}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          }),
        ),
      );

      const allOk = responses.every((r) => r.ok);
      const updatedPayment = await paymentsCol.findOne({ mainOrderId: seed.mainOrderId });
      const updatedOrder = await mainOrdersCol.findOne({ _id: seed.mainOrderId });
      const receiptCount = await receiptsCol.countDocuments({ gateway: 'paymob', transactionId: String(txnId) });

      const passed =
        allOk &&
        updatedPayment?.status === 'CAPTURED' &&
        updatedOrder?.status === 'PAID' &&
        receiptCount === 1;

      recordTest({
        id: 'SEC04-SC04',
        name: 'Ten Concurrent Webhooks Stress Test',
        scenario: '10 parallel concurrent requests; verify zero race condition and exactly 1 DB receipt',
        expected: '10x HTTP 200, exactly 1 DB receipt, Payment=CAPTURED, MainOrder=PAID',
        actual: `AllOk=${allOk}, Receipts=${receiptCount}, Payment=${updatedPayment?.status}, Order=${updatedOrder?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - t0,
      });
    }

    // =========================================================================
    // SCENARIO 5: REPEATED WEBHOOK REPLAY AFTER SUCCESSFUL PROCESSING
    // =========================================================================
    {
      const t0 = Date.now();
      const seed = await seedOrderAndPayment('SEC04_REPLAY', 150.0);
      const txnId = 7415001;
      seededTxnIds.push(String(txnId));

      const payload = createPaymobPayload(txnId, seed.orderNumber, 15000);
      const hmac = computeStandard20FieldHmac(payload.obj, hmacSecret);

      // Initial execution
      const initialRes = await fetch(`${baseUrl}/payments/webhook/paymob?hmac=${hmac}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const initialData = await initialRes.json();

      // Wait 1 second and replay
      await new Promise((r) => setTimeout(r, 1000));

      const replayRes = await fetch(`${baseUrl}/payments/webhook/paymob?hmac=${hmac}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const replayData = await replayRes.json();

      const receipt = await receiptsCol.findOne({ gateway: 'paymob', transactionId: String(txnId) });

      const passed =
        initialRes.ok &&
        replayRes.ok &&
        initialData.status === 'PROCESSED_SUCCESS' &&
        replayData.status === 'PROCESSED_SUCCESS' &&
        replayData.isDuplicate === true &&
        receipt?.attempts >= 2;

      recordTest({
        id: 'SEC04-SC05',
        name: 'Sequential Webhook Replay Immunity',
        scenario: 'Webhook resent 1 second after successful capture; returns idempotent 200 with attempts count',
        expected: 'Initial=PROCESSED_SUCCESS, Replay=PROCESSED_SUCCESS (isDuplicate: true), attempts>=2',
        actual: `Initial=${initialData.status}, Replay=${replayData.status}, isDuplicate=${replayData.isDuplicate}, attempts=${receipt?.attempts}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - t0,
      });
    }

    // =========================================================================
    // SCENARIO 6: CONFLICTING FINANCIAL PAYLOAD REJECTION
    // =========================================================================
    {
      const t0 = Date.now();
      const seed = await seedOrderAndPayment('SEC04_CONFLICT', 200.0);
      const txnId = 7420001;
      seededTxnIds.push(String(txnId));

      // 1. Process valid transaction of 200.00 EGP (20000 cents)
      const validPayload = createPaymobPayload(txnId, seed.orderNumber, 20000);
      const validHmac = computeStandard20FieldHmac(validPayload.obj, hmacSecret);

      await fetch(`${baseUrl}/payments/webhook/paymob?hmac=${validHmac}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(validPayload),
      });

      // 2. Attacker sends DIFFERENT amount (500.00 EGP = 50000 cents) using SAME transaction ID
      const conflictPayload = createPaymobPayload(txnId, seed.orderNumber, 50000);
      const conflictHmac = computeStandard20FieldHmac(conflictPayload.obj, hmacSecret);

      const conflictRes = await fetch(`${baseUrl}/payments/webhook/paymob?hmac=${conflictHmac}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(conflictPayload),
      });
      const conflictData = await conflictRes.json();

      const passed =
        conflictData.success === false &&
        conflictData.status === 'CONFLICT_DETECTED';

      recordTest({
        id: 'SEC04-SC06',
        name: 'Conflicting Financial Payload Tampering Rejection',
        scenario: 'Attacker resends existing transaction ID with altered amount; must be rejected with CONFLICT_DETECTED',
        expected: 'success=false, status=CONFLICT_DETECTED',
        actual: `success=${conflictData.success}, status=${conflictData.status}, message=${conflictData.message}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - t0,
      });
    }

    // =========================================================================
    // SCENARIO 7: DUPLICATE WALLET LEDGER ENTRY PROTECTION
    // =========================================================================
    {
      const t0 = Date.now();
      const testRef = `SETTLEMENT-TEST-${Date.now()}`;
      const entityId = new Types.ObjectId();

      // Insert first ledger entry with reference
      await ledgerCol.insertOne({
        sellingEntityId: entityId,
        reference: testRef,
        amount: 100,
        currency: 'EGP',
        type: 'CREDIT',
        status: 'SETTLED',
        description: 'First legitimate settlement credit',
        createdAt: new Date(),
      });

      // Attempt duplicate ledger entry with exact same reference
      let duplicateCaught = false;
      let errorCode = 0;
      try {
        await ledgerCol.insertOne({
          sellingEntityId: entityId,
          reference: testRef,
          amount: 100,
          currency: 'EGP',
          type: 'CREDIT',
          status: 'SETTLED',
          description: 'Duplicate illegal credit attempt',
          createdAt: new Date(),
        });
      } catch (err: any) {
        duplicateCaught = true;
        errorCode = err?.code || 0;
      }

      // Cleanup test ledger entry
      await ledgerCol.deleteOne({ reference: testRef });

      const passed = duplicateCaught && errorCode === 11000;

      recordTest({
        id: 'SEC04-SC07',
        name: 'Unique Financial Ledger Reference Constraint',
        scenario: 'Attempt second wallet credit with same settlement reference; rejected by MongoDB unique index E11000',
        expected: 'Duplicate error code 11000 caught; second entry prevented',
        actual: `duplicateCaught=${duplicateCaught}, errorCode=${errorCode}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - t0,
      });
    }

    // =========================================================================
    // SCENARIO 8: WORKER CRASH TIMEOUT SAFE RECOVERY
    // =========================================================================
    {
      const t0 = Date.now();
      const seed = await seedOrderAndPayment('SEC04_CRASH', 310.0);
      const txnId = 7431001;
      seededTxnIds.push(String(txnId));

      // Simulate a receipt left in PROCESSING status 75 seconds ago due to worker crash
      await receiptsCol.insertOne({
        gateway: 'paymob',
        transactionId: String(txnId),
        orderIdentifier: seed.orderNumber,
        amountCents: 31000,
        currency: 'EGP',
        payloadFingerprint: crypto
          .createHash('sha256')
          .update(`paymob:${txnId}:31000:EGP:${seed.orderNumber}`)
          .digest('hex'),
        status: 'PROCESSING',
        firstReceivedAt: new Date(Date.now() - 75000),
        updatedAt: new Date(Date.now() - 75000),
        attempts: 1,
      });

      const payload = createPaymobPayload(txnId, seed.orderNumber, 31000);
      const hmac = computeStandard20FieldHmac(payload.obj, hmacSecret);

      // Re-delivery of webhook
      const res = await fetch(`${baseUrl}/payments/webhook/paymob?hmac=${hmac}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();

      const receipt = await receiptsCol.findOne({ gateway: 'paymob', transactionId: String(txnId) });
      const updatedPayment = await paymentsCol.findOne({ mainOrderId: seed.mainOrderId });
      const updatedOrder = await mainOrdersCol.findOne({ _id: seed.mainOrderId });

      const passed =
        res.ok &&
        data.status === 'PROCESSED_SUCCESS' &&
        receipt?.status === 'PROCESSED_SUCCESS' &&
        updatedPayment?.status === 'CAPTURED' &&
        updatedOrder?.status === 'PAID';

      recordTest({
        id: 'SEC04-SC08',
        name: 'Worker Crash Timeout Safe Recovery',
        scenario: 'Worker crashed leaving receipt in PROCESSING (>60s); incoming webhook recovers and fulfills',
        expected: 'status=PROCESSED_SUCCESS, Payment=CAPTURED, MainOrder=PAID, receipt=PROCESSED_SUCCESS',
        actual: `HTTP ${res.status}, data.status=${data.status}, receipt.status=${receipt?.status}, Order=${updatedOrder?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - t0,
      });
    }

    // =========================================================================
    // SCENARIO 9: REGRESSION - INVALID HMAC REMAINS STRICTLY REJECTED
    // =========================================================================
    {
      const t0 = Date.now();
      const payload = createPaymobPayload(7499001, 'SEC04_REG_BADHMAC', 10000);
      const invalidHmac = 'b'.repeat(128);

      const res = await fetch(`${baseUrl}/payments/webhook/paymob?hmac=${invalidHmac}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const passed = res.status === 401;

      recordTest({
        id: 'SEC04-SC09',
        name: 'Regression: Tampered HMAC Signature Rejection',
        scenario: 'Webhook arrives with invalid 128-char HMAC; assert HTTP 401 Unauthorized',
        expected: 'HTTP 401 Unauthorized',
        actual: `HTTP ${res.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - t0,
      });
    }

    // =========================================================================
    // SCENARIO 10: REGRESSION - UNDERPAYMENT RECONCILIATION GUARD
    // =========================================================================
    {
      const t0 = Date.now();
      const seed = await seedOrderAndPayment('SEC04_REG_UNDERPAY', 350.0);
      const txnId = 7499002;
      seededTxnIds.push(String(txnId));

      // Attempt to pay 100.00 EGP (10000 cents) for a 350.00 EGP order
      const payload = createPaymobPayload(txnId, seed.orderNumber, 10000);
      const hmac = computeStandard20FieldHmac(payload.obj, hmacSecret);

      const res = await fetch(`${baseUrl}/payments/webhook/paymob?hmac=${hmac}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();

      const updatedPayment = await paymentsCol.findOne({ mainOrderId: seed.mainOrderId });
      const updatedOrder = await mainOrdersCol.findOne({ _id: seed.mainOrderId });

      const passed =
        data.status === 'RECONCILIATION_FAILED' &&
        ['FAILED', 'REQUIRES_MANUAL_REVIEW'].includes(updatedPayment?.status || '') &&
        updatedOrder?.status === 'PENDING_PAYMENT';

      recordTest({
        id: 'SEC04-SC10',
        name: 'Regression: Underpayment Price Tampering Guard',
        scenario: 'Webhook reports 100 EGP for 350 EGP obligation; assert RECONCILIATION_FAILED, Payment=FAILED, Order unpaid',
        expected: 'status=RECONCILIATION_FAILED, Payment=FAILED, MainOrder=PENDING_PAYMENT',
        actual: `status=${data.status}, Payment=${updatedPayment?.status}, MainOrder=${updatedOrder?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - t0,
      });
    }

    // =========================================================================
    // SCENARIO 11: REGRESSION - AUTHORITATIVE STATUS INQUIRY
    // =========================================================================
    {
      const t0 = Date.now();
      const seed = await seedOrderAndPayment('SEC04_REG_STATUS', 220.0);
      const txnId = 7499003;
      seededTxnIds.push(String(txnId));

      const attemptId = `att_p4_${Date.now()}`;
      const attemptObjectId = new Types.ObjectId();
      const merchantOrderReference = `${seed.orderNumber}_${attemptId}`;

      await paymentAttemptsCol.insertOne({
        _id: attemptObjectId,
        attemptId,
        orderId: seed.mainOrderId,
        paymentId: seed.paymentId,
        provider: 'PAYMOB',
        attemptNumber: 1,
        merchantOrderReference,
        status: 'PENDING',
        amountCents: 22000,
        currency: 'EGP',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      seededPaymentAttemptIds.push(attemptObjectId);

      // Assert unauthenticated status inquiry is rejected with HTTP 401
      const unauthRes = await fetch(`${baseUrl}/payments/status/${seed.orderNumber}?attemptId=${attemptId}`);
      const unauthBlocked = unauthRes.status === 401;

      // Seed user and sign JWT token for authorized customer inquiry
      const usersCol = db.collection('users');
      await usersCol.insertOne({
        _id: seed.customerId,
        email: `cust-${seed.orderNumber}@test.com`,
        roles: ['customer'],
        tokenVersion: 1,
        createdAt: new Date(),
      });

      const token = jwt.sign(
        { sub: seed.customerId.toString(), id: seed.customerId.toString(), roles: ['customer'], tokenVersion: 1 },
        process.env.ACCESS_TOKEN_SECRET || 'Yossef@mo11',
        { expiresIn: '1h' },
      );

      // Missing attemptId rejected with HTTP 400
      const missingAttemptRes = await fetch(`${baseUrl}/payments/status/${seed.orderNumber}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const missingAttemptBlocked = missingAttemptRes.status === 400;

      // Check status before fulfillment (authenticated with attemptId)
      const beforeRes = await fetch(`${baseUrl}/payments/status/${seed.orderNumber}?attemptId=${attemptId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const beforeData = await beforeRes.json();

      // Fulfill with merchant_order_id referencing the attempt
      const payload = createPaymobPayload(txnId, seed.orderNumber, 22000);
      payload.obj.order.merchant_order_id = merchantOrderReference;
      const hmac = computeStandard20FieldHmac(payload.obj, hmacSecret);

      await fetch(`${baseUrl}/payments/webhook/paymob?hmac=${hmac}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      // Check status after fulfillment (authenticated with attemptId)
      const afterRes = await fetch(`${baseUrl}/payments/status/${seed.orderNumber}?attemptId=${attemptId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const afterData = await afterRes.json();

      const passed =
        unauthBlocked &&
        missingAttemptBlocked &&
        beforeData.isPaid === false &&
        beforeData.activeAttemptMatched === true &&
        afterData.isPaid === true &&
        afterData.activeAttemptMatched === true &&
        afterData.paymentStatus === 'CAPTURED' &&
        afterData.orderStatus === 'PAID';

      recordTest({
        id: 'SEC04-SC11',
        name: 'Regression: Authoritative Payment Status Inquiry',
        scenario: 'GET /payments/status/:orderNumber query before and after webhook fulfillment',
        expected: 'Missing attemptId: HTTP 400. Unauth: HTTP 401. Before: isPaid=false. After: isPaid=true, paymentStatus=CAPTURED, orderStatus=PAID',
        actual: `Unauth=${unauthRes.status}, MissingAttempt=${missingAttemptRes.status}. Before: isPaid=${beforeData.isPaid}. After: isPaid=${afterData.isPaid}, paymentStatus=${afterData.paymentStatus}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - t0,
      });
    }
  } finally {
    console.log('\n[Teardown] Cleaning up seeded test documents from MongoDB...');
    await cleanupSeeded();
    await mongoose.disconnect();
    if (redisClient) {
      await redisClient.quit();
    }
    console.log('[Teardown] Cleanup complete and connections closed.\n');
  }

  // Print Summary Table
  console.log('================================================================================');
  console.log('   PHASE 4 IDEMPOTENCY & REPLAY AUDIT SUMMARY (SEC-04)');
  console.log('================================================================================');
  const passedCount = results.filter((r) => r.status === 'PASSED').length;
  const failedCount = results.filter((r) => r.status === 'FAILED').length;
  console.log(`Total Scenarios Executed: ${results.length}`);
  console.log(`✓ Passed:                 ${passedCount}`);
  console.log(`✗ Failed:                 ${failedCount}`);
  console.log(
    `Idempotency Health:       ${failedCount === 0 ? '100% SUCCESS' : 'VULNERABILITIES DETECTED'}`,
  );
  console.log('================================================================================\n');

  if (failedCount > 0) {
    process.exit(1);
  }
}

runPhase4Verification().catch((err) => {
  console.error('[Fatal Error in Phase 4 Verification]:', err);
  process.exit(1);
});
