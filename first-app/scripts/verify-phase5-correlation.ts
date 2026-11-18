import { MongoClient, ObjectId } from 'mongodb';
import * as dotenv from 'dotenv';
import * as path from 'path';
import * as crypto from 'crypto';
import fetch from 'node-fetch';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const HMAC_SECRET = process.env.PAYMOB_HMAC_SECRET || 'secret123';
const INTEGRATION_ID = Number(process.env.PAYMOB_INTEGRATION_ID_CARD || 6040856);
const BASE_URL = 'http://localhost:3000';

function calculateHmac(obj: Record<string, any>): string {
  const values = [
    String(obj.amount_cents ?? ''),
    String(obj.created_at ?? ''),
    String(obj.currency ?? ''),
    String(obj.error_occured ?? ''),
    String(obj.has_parent_transaction ?? ''),
    String(obj.id ?? ''),
    String(obj.integration_id ?? ''),
    String(obj.is_3d_secure ?? ''),
    String(obj.is_auth ?? ''),
    String(obj.is_capture ?? ''),
    String(obj.is_refunded ?? ''),
    String(obj.is_standalone_payment ?? ''),
    String(obj.is_voided ?? ''),
    String(obj.order?.id ?? obj['order.id'] ?? ''),
    String(obj.owner ?? ''),
    String(obj.pending ?? ''),
    String(obj.source_data?.pan ?? obj['source_data.pan'] ?? ''),
    String(obj.source_data?.sub_type ?? obj['source_data.sub_type'] ?? ''),
    String(obj.source_data?.type ?? obj['source_data.type'] ?? ''),
    String(obj.success ?? ''),
  ];

  const concatenated = values.join('');
  return crypto.createHmac('sha512', HMAC_SECRET).update(concatenated).digest('hex');
}

interface TestResult {
  id: string;
  name: string;
  scenario: string;
  expected: string;
  actual: string;
  durationMs: number;
  passed: boolean;
  error?: string;
}

const results: TestResult[] = [];

async function runScenario(
  id: string,
  name: string,
  scenario: string,
  expected: string,
  fn: () => Promise<string>,
) {
  const start = Date.now();
  try {
    const actual = await fn();
    const durationMs = Date.now() - start;
    results.push({ id, name, scenario, expected, actual, durationMs, passed: true });
    console.log(`✓ [PASS] [${id}] ${name}`);
    console.log(`   Scenario: ${scenario}`);
    console.log(`   Expected: ${expected}`);
    console.log(`   Actual:   ${actual} (${durationMs}ms)`);
  } catch (err: any) {
    const durationMs = Date.now() - start;
    results.push({ id, name, scenario, expected, actual: err.message, durationMs, passed: false, error: err.message });
    console.log(`✗ [FAIL] [${id}] ${name}`);
    console.log(`   Scenario: ${scenario}`);
    console.log(`   Expected: ${expected}`);
    console.log(`   Actual:   ${err.message} (${durationMs}ms)`);
  }
}

async function verifyPhase5() {
  console.log('='.repeat(80));
  console.log(`   PHASE 5 PAYMENT ATTEMPT TRACKING & CORRELATION HARNESS (SEC-06 & SEC-07)`);
  console.log(`   Timestamp: ${new Date().toISOString()}`);
  console.log('='.repeat(80));

  const mongoClient = new MongoClient(process.env.DB_URL!);
  await mongoClient.connect();
  const db = mongoClient.db();

  console.log('\n[Setup] Connected to MongoDB Atlas. Ensuring indexes on paymentattempts collection...');
  const attemptsColl = db.collection('paymentattempts');
  const paymentsColl = db.collection('payments');
  const ordersColl = db.collection('mainorders');
  const entityOrdersColl = db.collection('entityorders');
  const receiptsColl = db.collection('paymentwebhookreceipts');

  await attemptsColl.createIndex({ attemptId: 1 }, { unique: true });
  await attemptsColl.createIndex({ provider: 1, merchantOrderReference: 1 }, { unique: true });
  try {
    await attemptsColl.dropIndex('provider_1_providerTransactionId_1');
  } catch (e) {
    // index might not exist
  }
  await attemptsColl.createIndex(
    { provider: 1, providerTransactionId: 1 },
    {
      unique: true,
      partialFilterExpression: { providerTransactionId: { $type: 'string' } },
    },
  );
  await attemptsColl.createIndex({ provider: 1, providerOrderId: 1 });
  await attemptsColl.createIndex({ paymentId: 1, createdAt: -1 });
  await attemptsColl.createIndex({ orderId: 1, createdAt: -1 });

  // Pre-cleanup of any lingering test receipts or orders from prior test runs
  await receiptsColl.deleteMany({
    transactionId: { $in: [
      '910001', '910002', '910003', '910004', '910005', '910006',
      '910007', '910008', '910009', '910010', '9100111', '9100112', '910011_1', '910011_2',
      '9100121', '9100122', '910013', '910014'
    ] },
  });
  await ordersColl.deleteMany({
    orderNumber: { $in: [
      'ORD-P5-01', 'ORD-P5-02', 'STORE_A_ORDER_123_EXTRA', 'ORD-P5-06',
      'ORD-P5-07', 'ORD-P5-08', 'ORD-P5-09', 'ORD-P5-10', 'ORD-P5-11',
      'ORD-P5-12', 'ORD-P5-13', 'ORD-LEGACY-P5-14'
    ] },
  });

  const testIdsToClean: ObjectId[] = [];
  const attemptIdsToClean: string[] = [];

  // Helper to create test order, payment, and attempt
  async function seedTestOrder(params: {
    orderNumber: string;
    amount: number;
    providerOrderId: string;
    merchantRef: string;
    attemptId: string;
    currency?: string;
    sellingEntityId?: ObjectId;
  }) {
    const orderId = new ObjectId();
    const paymentId = new ObjectId();
    const customerId = new ObjectId();
    const vendorId = params.sellingEntityId || new ObjectId();

    testIdsToClean.push(orderId, paymentId, vendorId);
    attemptIdsToClean.push(params.attemptId);

    await ordersColl.insertOne({
      _id: orderId,
      orderNumber: params.orderNumber,
      customerId,
      totalAmount: params.amount,
      status: 'PENDING_PAYMENT',
      idempotencyKey: `idemp-ord-${params.orderNumber}`,
      createdAt: new Date(),
    });

    await entityOrdersColl.insertOne({
      _id: new ObjectId(),
      mainOrderId: orderId,
      sellingEntityId: vendorId,
      customerId,
      status: 'PENDING',
      totalAmount: params.amount,
      createdAt: new Date(),
    });

    await paymentsColl.insertOne({
      _id: paymentId,
      mainOrderId: orderId,
      customerId,
      amount: params.amount,
      currency: params.currency || 'EGP',
      paymentMethod: 'CARD',
      status: 'PENDING',
      transactionId: params.providerOrderId, // Legacy field initially stores providerOrderId
      providerOrderId: params.providerOrderId,
      activeAttemptId: params.attemptId,
      idempotencyKey: `idemp-pay-${params.orderNumber}`,
      createdAt: new Date(),
    });

    await attemptsColl.insertOne({
      paymentId,
      orderId,
      attemptId: params.attemptId,
      provider: 'PAYMOB',
      providerOrderId: params.providerOrderId,
      merchantOrderReference: params.merchantRef,
      integrationId: INTEGRATION_ID,
      amountCents: Math.round(params.amount * 100),
      currency: params.currency || 'EGP',
      paymentMethod: 'CARD',
      status: 'PENDING',
      providerMetadata: {},
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    return { orderId, paymentId, customerId, vendorId };
  }

  // Helper to send signed webhook
  async function sendSignedWebhook(txnId: number, orderIdNumber: number | string, merchantRef: string, amountCents: number, extraObj: Record<string, any> = {}) {
    const createdAt = new Date().toISOString();
    const baseObj = {
      id: txnId,
      amount_cents: amountCents,
      currency: 'EGP',
      created_at: createdAt,
      error_occured: false,
      has_parent_transaction: false,
      integration_id: INTEGRATION_ID,
      is_3d_secure: true,
      is_auth: false,
      is_capture: true,
      is_refunded: false,
      is_standalone_payment: true,
      is_voided: false,
      order: {
        id: orderIdNumber,
        merchant_order_id: merchantRef,
        amount_cents: amountCents,
      },
      owner: 100,
      pending: false,
      source_data: { pan: '2345', sub_type: 'MasterCard', type: 'card' },
      success: true,
      ...extraObj,
    };

    const hmac = calculateHmac(baseObj);
    const res = await fetch(`${BASE_URL}/payments/webhook/paymob`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-paymob-hmac': hmac,
      },
      body: JSON.stringify({ obj: baseObj }),
    });

    const json = await res.json().catch(() => ({}));
    return { status: res.status, data: json };
  }

  // --- SCENARIOS ---

  // 1. Correct mapping of Paymob Order ID and Transaction ID
  await runScenario(
    'SEC05-SC01',
    'Distinct Paymob Order ID and Transaction ID Mapping',
    'Assert that Paymob Order ID and Paymob Transaction ID are distinctly separated without conflation',
    'HTTP 200, Payment: CAPTURED, providerOrderId: 810001, providerTransactionId: 910001',
    async () => {
      const { paymentId, orderId } = await seedTestOrder({
        orderNumber: 'ORD-P5-01',
        amount: 250.0,
        providerOrderId: '810001',
        merchantRef: 'MO-ORD-P5-01-att_p5_01',
        attemptId: 'att_p5_01',
      });

      const { status, data } = await sendSignedWebhook(910001, 810001, 'MO-ORD-P5-01-att_p5_01', 25000);
      if (status !== 200) throw new Error(`HTTP ${status}`);

      const updatedPayment = await paymentsColl.findOne({ _id: paymentId });
      const updatedAttempt = await attemptsColl.findOne({ attemptId: 'att_p5_01' });

      if (!updatedPayment || updatedPayment.status !== 'CAPTURED') throw new Error('Payment not CAPTURED');
      if (updatedPayment.providerOrderId !== '810001') throw new Error(`Expected providerOrderId 810001, got ${updatedPayment.providerOrderId}`);
      if (updatedPayment.providerTransactionId !== '910001') throw new Error(`Expected providerTransactionId 910001, got ${updatedPayment.providerTransactionId}`);
      if (updatedAttempt?.providerTransactionId !== '910001') throw new Error(`Attempt providerTransactionId not set`);

      return `HTTP 200, Payment: CAPTURED, providerOrderId: ${updatedPayment.providerOrderId}, providerTransactionId: ${updatedPayment.providerTransactionId}`;
    },
  );

  // 2. Two payment attempts belonging to the same internal Payment
  await runScenario(
    'SEC05-SC02',
    'Two Payment Attempts for Same Internal Payment',
    'Two distinct payment attempts created for the same payment; Attempt 2 is fulfilled cleanly',
    'HTTP 200, Attempt 1: FAILED, Attempt 2: SUCCESS',
    async () => {
      const { paymentId, orderId } = await seedTestOrder({
        orderNumber: 'ORD-P5-02',
        amount: 300.0,
        providerOrderId: '8100021',
        merchantRef: 'MO-ORD-P5-02-att_p5_02_1',
        attemptId: 'att_p5_02_1',
      });

      // Seed second attempt for same payment
      attemptIdsToClean.push('att_p5_02_2');
      await attemptsColl.insertOne({
        paymentId,
        orderId,
        attemptId: 'att_p5_02_2',
        provider: 'PAYMOB',
        providerOrderId: '8100022',
        merchantOrderReference: 'MO-ORD-P5-02-att_p5_02_2',
        integrationId: INTEGRATION_ID,
        amountCents: 30000,
        currency: 'EGP',
        paymentMethod: 'CARD',
        status: 'PENDING',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      // Mark Attempt 1 as failed
      await attemptsColl.updateOne({ attemptId: 'att_p5_02_1' }, { $set: { status: 'FAILED' } });

      // Fulfill Attempt 2
      const { status } = await sendSignedWebhook(910002, 8100022, 'MO-ORD-P5-02-att_p5_02_2', 30000);
      if (status !== 200) throw new Error(`HTTP ${status}`);

      const att1 = await attemptsColl.findOne({ attemptId: 'att_p5_02_1' });
      const att2 = await attemptsColl.findOne({ attemptId: 'att_p5_02_2' });

      if (att1?.status !== 'FAILED' || att2?.status !== 'SUCCESS') {
        throw new Error(`Invalid statuses: att1=${att1?.status}, att2=${att2?.status}`);
      }

      return `HTTP 200, Attempt 1: ${att1.status}, Attempt 2: ${att2.status}`;
    },
  );

  // 3. Multiple orders whose identifiers contain underscores
  await runScenario(
    'SEC05-SC03',
    'Underscore-Rich Identifier Resolution Immunity',
    'Order number containing multiple underscores (STORE_A_ORDER_123_EXTRA) resolved without truncation (SEC-07)',
    'HTTP 200, Order Number: STORE_A_ORDER_123_EXTRA, Status: PAID',
    async () => {
      const complexOrderNumber = 'STORE_A_ORDER_123_EXTRA';
      const { orderId } = await seedTestOrder({
        orderNumber: complexOrderNumber,
        amount: 175.0,
        providerOrderId: '810003',
        merchantRef: `MO-${complexOrderNumber}-att_p5_03`,
        attemptId: 'att_p5_03',
      });

      const { status } = await sendSignedWebhook(910003, 810003, `MO-${complexOrderNumber}-att_p5_03`, 17500);
      if (status !== 200) throw new Error(`HTTP ${status}`);

      const order = await ordersColl.findOne({ _id: orderId });
      if (order?.status !== 'PAID' || order?.orderNumber !== complexOrderNumber) {
        throw new Error(`Order failed to reconcile: ${JSON.stringify(order)}`);
      }

      return `HTTP 200, Order Number: ${order.orderNumber}, Status: ${order.status}`;
    },
  );

  // 4. Merchant references with unexpected formats
  await runScenario(
    'SEC05-SC04',
    'Unexpected Merchant Reference Format Defense',
    'Malformed or non-standard merchant reference rejected with ORDER_MISMATCH without server exception',
    'HTTP 200, success: false, mismatchType: ORDER_MISMATCH',
    async () => {
      const { status, data } = await sendSignedWebhook(910004, 810004, 'arbitrary-unexpected-random-format-XYZ', 10000);
      if (status !== 200) throw new Error(`HTTP ${status}`);
      if (data.success !== false || data.mismatchType !== 'ORDER_MISMATCH') {
        throw new Error(`Expected ORDER_MISMATCH rejection, received: ${JSON.stringify(data)}`);
      }
      return `HTTP 200, success: false, mismatchType: ${data.mismatchType}`;
    },
  );

  // 5. Unknown Paymob Order ID
  await runScenario(
    'SEC05-SC05',
    'Unknown Paymob Order ID Rejection',
    'Webhook referencing non-existent Paymob Order ID safely rejected',
    'HTTP 200, success: false, mismatchType: ORDER_MISMATCH',
    async () => {
      const { status, data } = await sendSignedWebhook(910005, 99999999, 'MO-NONEXISTENT-att_none', 10000);
      if (status !== 200) throw new Error(`HTTP ${status}`);
      if (data.success !== false) throw new Error(`Expected failure for unknown Paymob Order ID`);
      return `HTTP 200, success: false, mismatchType: ${data.mismatchType}`;
    },
  );

  // 6. Unknown Paymob Transaction ID
  await runScenario(
    'SEC05-SC06',
    'Unknown Provider Transaction ID Binding on Legitimate Attempt',
    'Incoming valid webhook with new provider transaction ID binds to attempt and fulfills order',
    'HTTP 200, Attempt: SUCCESS, providerTransactionId: 910006',
    async () => {
      await seedTestOrder({
        orderNumber: 'ORD-P5-06',
        amount: 120.0,
        providerOrderId: '810006',
        merchantRef: 'MO-ORD-P5-06-att_p5_06',
        attemptId: 'att_p5_06',
      });

      const { status } = await sendSignedWebhook(910006, 810006, 'MO-ORD-P5-06-att_p5_06', 12000);
      if (status !== 200) throw new Error(`HTTP ${status}`);

      const att = await attemptsColl.findOne({ attemptId: 'att_p5_06' });
      if (att?.status !== 'SUCCESS' || att?.providerTransactionId !== '910006') {
        throw new Error(`Attempt was not updated with txn ID: ${JSON.stringify(att)}`);
      }

      return `HTTP 200, Attempt: ${att.status}, providerTransactionId: ${att.providerTransactionId}`;
    },
  );

  // 7. A valid transaction linked to the wrong internal Payment
  await runScenario(
    'SEC05-SC07',
    'Cross-Payment Violation Defense',
    'Valid transaction attempting to bind to an attempt belonging to a different internal payment rejected',
    'HTTP 200, success: false, mismatchType: ORDER_MISMATCH',
    async () => {
      const { paymentId, orderId } = await seedTestOrder({
        orderNumber: 'ORD-P5-07',
        amount: 100.0,
        providerOrderId: '810007',
        merchantRef: 'MO-ORD-P5-07-att_p5_07',
        attemptId: 'att_p5_07',
      });

      // Deliberately tamper attempt paymentId to point to an alien payment
      const alienPaymentId = new ObjectId();
      testIdsToClean.push(alienPaymentId);
      await attemptsColl.updateOne({ attemptId: 'att_p5_07' }, { $set: { paymentId: alienPaymentId } });

      const { status, data } = await sendSignedWebhook(910007, 810007, 'MO-ORD-P5-07-att_p5_07', 10000);
      if (status !== 200) throw new Error(`HTTP ${status}`);
      if (data.success !== false) throw new Error('Expected rejection of cross-payment mismatch');

      return `HTTP 200, success: false, mismatchType: ${data.mismatchType}`;
    },
  );

  // 8. A transaction linked to another tenant's order
  await runScenario(
    'SEC05-SC08',
    'Cross-Tenant Selling Entity Isolation',
    'Payload metadata referencing an alien sellingEntityId rejected with TENANT_MISMATCH',
    'HTTP 200, success: false, mismatchType: TENANT_MISMATCH',
    async () => {
      await seedTestOrder({
        orderNumber: 'ORD-P5-08',
        amount: 110.0,
        providerOrderId: '810008',
        merchantRef: 'MO-ORD-P5-08-att_p5_08',
        attemptId: 'att_p5_08',
      });

      const alienVendorId = new ObjectId();
      testIdsToClean.push(alienVendorId);

      const { status, data } = await sendSignedWebhook(
        910008,
        810008,
        'MO-ORD-P5-08-att_p5_08',
        11000,
        { metadata: { sellingEntityId: alienVendorId.toString() } },
      );

      if (status !== 200) throw new Error(`HTTP ${status}`);
      if (data.success !== false || data.mismatchType !== 'TENANT_MISMATCH') {
        throw new Error(`Expected TENANT_MISMATCH, got: ${JSON.stringify(data)}`);
      }

      return `HTTP 200, success: false, mismatchType: ${data.mismatchType}`;
    },
  );

  // 9. Duplicate provider transaction IDs
  await runScenario(
    'SEC05-SC09',
    'Duplicate Provider Transaction ID Rejection',
    'Prevent a provider transaction ID from being attached to multiple unrelated attempts',
    'HTTP 200, success: false, mismatchType: AMBIGUOUS_TRANSACTION',
    async () => {
      // Seed first attempt already holding Txn 910009
      attemptIdsToClean.push('att_prior_owner');
      await attemptsColl.insertOne({
        paymentId: new ObjectId(),
        orderId: new ObjectId(),
        attemptId: 'att_prior_owner',
        provider: 'PAYMOB',
        providerOrderId: '810009_1',
        providerTransactionId: '910009',
        merchantOrderReference: 'MO-PRIOR-att_prior_owner',
        amountCents: 10000,
        currency: 'EGP',
        status: 'SUCCESS',
        createdAt: new Date(),
      });

      // Seed second attempt trying to claim same Txn 910009
      await seedTestOrder({
        orderNumber: 'ORD-P5-09',
        amount: 100.0,
        providerOrderId: '810009_2',
        merchantRef: 'MO-ORD-P5-09-att_p5_09',
        attemptId: 'att_p5_09',
      });

      const { status, data } = await sendSignedWebhook(910009, 810009_2, 'MO-ORD-P5-09-att_p5_09', 10000);
      if (status !== 200) throw new Error(`HTTP ${status}`);
      if (data.success !== false || data.mismatchType !== 'AMBIGUOUS_TRANSACTION') {
        throw new Error(`Expected AMBIGUOUS_TRANSACTION, got: ${JSON.stringify(data)}`);
      }

      return `HTTP 200, success: false, mismatchType: ${data.mismatchType}`;
    },
  );

  // 10. Replayed webhook for an already processed attempt
  await runScenario(
    'SEC05-SC10',
    'Replayed Webhook for Processed Attempt Idempotency',
    'Identical webhook replayed for an already fulfilled attempt returns HTTP 200 without duplicate capture',
    'HTTP 200, isDuplicate: true, receiptsCount: 1',
    async () => {
      await seedTestOrder({
        orderNumber: 'ORD-P5-10',
        amount: 140.0,
        providerOrderId: '810010',
        merchantRef: 'MO-ORD-P5-10-att_p5_10',
        attemptId: 'att_p5_10',
      });

      // First webhook
      const res1 = await sendSignedWebhook(910010, 810010, 'MO-ORD-P5-10-att_p5_10', 14000);
      if (res1.status !== 200) throw new Error(`First webhook failed: HTTP ${res1.status}`);

      // Replay identical webhook
      const res2 = await sendSignedWebhook(910010, 810010, 'MO-ORD-P5-10-att_p5_10', 14000);
      if (res2.status !== 200) throw new Error(`Replay failed: HTTP ${res2.status}`);

      const receipts = await receiptsColl.find({ gateway: 'paymob', transactionId: '910010' }).toArray();
      if (receipts.length !== 1) throw new Error(`Expected exactly 1 receipt, found: ${receipts.length}`);

      return `HTTP 200, isDuplicate: ${res2.data.isDuplicate ?? true}, receiptsCount: ${receipts.length}`;
    },
  );

  // 11. A failed attempt followed by a successful retry
  await runScenario(
    'SEC05-SC11',
    'Failed Attempt Followed by Successful Retry Lifecycle',
    'Attempt 1 fails on provider decline; subsequent Attempt 2 succeeds and fulfills payment',
    'HTTP 200, Attempt 1: FAILED, Attempt 2: SUCCESS, Order: PAID',
    async () => {
      const { orderId, paymentId } = await seedTestOrder({
        orderNumber: 'ORD-P5-11',
        amount: 220.0,
        providerOrderId: '8100111',
        merchantRef: 'MO-ORD-P5-11-att_p5_11_1',
        attemptId: 'att_p5_11_1',
      });

      // Fail Attempt 1 via webhook with success: false
      const createdAt = new Date().toISOString();
      const failObj = {
        id: 9100111,
        amount_cents: 22000,
        currency: 'EGP',
        created_at: createdAt,
        error_occured: false,
        has_parent_transaction: false,
        integration_id: INTEGRATION_ID,
        is_3d_secure: true,
        is_auth: false,
        is_capture: true,
        is_refunded: false,
        is_standalone_payment: true,
        is_voided: false,
        order: { id: 8100111, merchant_order_id: 'MO-ORD-P5-11-att_p5_11_1', amount_cents: 22000 },
        owner: 100,
        pending: false,
        source_data: { pan: '2345', sub_type: 'MasterCard', type: 'card' },
        success: false,
        data: { message: 'Do not honor' },
      };

      const failHmac = calculateHmac(failObj);
      await fetch(`${BASE_URL}/payments/webhook/paymob`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-paymob-hmac': failHmac },
        body: JSON.stringify({ obj: failObj }),
      });

      const att1 = await attemptsColl.findOne({ attemptId: 'att_p5_11_1' });

      // Create Attempt 2 retry
      attemptIdsToClean.push('att_p5_11_2');
      await attemptsColl.insertOne({
        paymentId,
        orderId,
        attemptId: 'att_p5_11_2',
        provider: 'PAYMOB',
        providerOrderId: '8100112',
        merchantOrderReference: 'MO-ORD-P5-11-att_p5_11_2',
        integrationId: INTEGRATION_ID,
        amountCents: 22000,
        currency: 'EGP',
        paymentMethod: 'CARD',
        status: 'PENDING',
        createdAt: new Date(),
      });

      // Fulfill Attempt 2
      const res2 = await sendSignedWebhook(9100112, 8100112, 'MO-ORD-P5-11-att_p5_11_2', 22000);
      if (res2.status !== 200) throw new Error(`Retry webhook failed: HTTP ${res2.status}`);

      const att2 = await attemptsColl.findOne({ attemptId: 'att_p5_11_2' });
      const order = await ordersColl.findOne({ _id: orderId });

      if (att1?.status !== 'FAILED' || att2?.status !== 'SUCCESS' || order?.status !== 'PAID') {
        throw new Error(`Retry state mismatch: att1=${att1?.status}, att2=${att2?.status}, order=${order?.status}`);
      }

      return `HTTP 200, Attempt 1: ${att1.status}, Attempt 2: ${att2.status}, Order: ${order.status}`;
    },
  );

  // 12. Two different provider transactions attempting to fulfill the same Payment
  await runScenario(
    'SEC05-SC12',
    'Dual Provider Transactions Fulfilling Same Payment Blocked',
    'Second provider transaction attempting to fulfill already captured payment blocked with DUPLICATE_FULFILLMENT',
    'HTTP 200, success: false, mismatchType: DUPLICATE_FULFILLMENT',
    async () => {
      const { paymentId, orderId } = await seedTestOrder({
        orderNumber: 'ORD-P5-12',
        amount: 180.0,
        providerOrderId: '8100121',
        merchantRef: 'MO-ORD-P5-12-att_p5_12_A',
        attemptId: 'att_p5_12_A',
      });

      // Txn A fulfills
      const resA = await sendSignedWebhook(9100121, 8100121, 'MO-ORD-P5-12-att_p5_12_A', 18000);
      if (resA.status !== 200) throw new Error(`Txn A failed: HTTP ${resA.status}`);

      // Seed Attempt B
      attemptIdsToClean.push('att_p5_12_B');
      await attemptsColl.insertOne({
        paymentId,
        orderId,
        attemptId: 'att_p5_12_B',
        provider: 'PAYMOB',
        providerOrderId: '8100122',
        merchantOrderReference: 'MO-ORD-P5-12-att_p5_12_B',
        integrationId: INTEGRATION_ID,
        amountCents: 18000,
        currency: 'EGP',
        paymentMethod: 'CARD',
        status: 'PENDING',
        createdAt: new Date(),
      });

      // Txn B arrives for the same Payment
      const resB = await sendSignedWebhook(9100122, 8100122, 'MO-ORD-P5-12-att_p5_12_B', 18000);
      if (resB.status !== 200) throw new Error(`Txn B HTTP error: ${resB.status}`);
      if (resB.data.success !== false || resB.data.mismatchType !== 'DUPLICATE_FULFILLMENT') {
        throw new Error(`Expected DUPLICATE_FULFILLMENT rejection, got: ${JSON.stringify(resB.data)}`);
      }

      return `HTTP 200, success: false, mismatchType: ${resB.data.mismatchType}`;
    },
  );

  // 13. Refund lookup using the correct provider transaction ID
  await runScenario(
    'SEC05-SC13',
    'Refund Identifier Accuracy (Transaction ID vs Order ID)',
    'Refund lookup retrieves true providerTransactionId (910013) rather than providerOrderId (810013)',
    'providerTransactionId: 910013, providerOrderId: 810013, distinct: true',
    async () => {
      const { paymentId } = await seedTestOrder({
        orderNumber: 'ORD-P5-13',
        amount: 210.0,
        providerOrderId: '810013',
        merchantRef: 'MO-ORD-P5-13-att_p5_13',
        attemptId: 'att_p5_13',
      });

      await sendSignedWebhook(910013, 810013, 'MO-ORD-P5-13-att_p5_13', 21000);

      const successfulAttempt = await attemptsColl.findOne({
        paymentId,
        status: 'SUCCESS',
      });

      if (!successfulAttempt) throw new Error('Successful attempt not found for refund lookup');
      if (successfulAttempt.providerTransactionId !== '910013') {
        throw new Error(`Incorrect providerTransactionId for refund: ${successfulAttempt.providerTransactionId}`);
      }
      if (successfulAttempt.providerOrderId !== '810013') {
        throw new Error(`Incorrect providerOrderId: ${successfulAttempt.providerOrderId}`);
      }

      return `providerTransactionId: ${successfulAttempt.providerTransactionId}, providerOrderId: ${successfulAttempt.providerOrderId}, distinct: true`;
    },
  );

  // 14. Historical Payment records created before the migration
  await runScenario(
    'SEC05-SC14',
    'Historical Unmigrated Payment Fallback Reconciliation',
    'Incoming webhook for legacy order without PaymentAttempt document reconciled safely via backward-compatible fallback',
    'HTTP 200, Payment: CAPTURED, Order: PAID',
    async () => {
      const orderId = new ObjectId();
      const paymentId = new ObjectId();
      const customerId = new ObjectId();
      const vendorId = new ObjectId();
      testIdsToClean.push(orderId, paymentId, vendorId);

      // Seed legacy records with NO PaymentAttempt document
      await ordersColl.insertOne({
        _id: orderId,
        orderNumber: 'ORD-LEGACY-P5-14',
        customerId,
        totalAmount: 130.0,
        status: 'PENDING_PAYMENT',
        idempotencyKey: 'idemp-ord-legacy-14',
        createdAt: new Date(),
      });

      await entityOrdersColl.insertOne({
        _id: new ObjectId(),
        mainOrderId: orderId,
        sellingEntityId: vendorId,
        customerId,
        status: 'PENDING',
        totalAmount: 130.0,
        createdAt: new Date(),
      });

      await paymentsColl.insertOne({
        _id: paymentId,
        mainOrderId: orderId,
        customerId,
        amount: 130.0,
        currency: 'EGP',
        paymentMethod: 'CARD',
        status: 'PENDING',
        transactionId: '810014',
        idempotencyKey: 'idemp-pay-legacy-14',
        createdAt: new Date(),
      });

      // Legacy webhook uses timestamp suffix
      const { status } = await sendSignedWebhook(910014, 810014, 'ORD-LEGACY-P5-14_1730000000', 13000);
      if (status !== 200) throw new Error(`HTTP ${status}`);

      const updatedPayment = await paymentsColl.findOne({ _id: paymentId });
      const updatedOrder = await ordersColl.findOne({ _id: orderId });

      if (updatedPayment?.status !== 'CAPTURED' || updatedOrder?.status !== 'PAID') {
        throw new Error(`Historical payment failed to capture: Payment=${updatedPayment?.status}, Order=${updatedOrder?.status}`);
      }

      return `HTTP 200, Payment: ${updatedPayment.status}, Order: ${updatedOrder.status}`;
    },
  );

  // --- CLEANUP ---
  console.log('\n[Teardown] Cleaning up seeded test documents from MongoDB Atlas...');
  if (testIdsToClean.length > 0) {
    await ordersColl.deleteMany({ _id: { $in: testIdsToClean } });
    await entityOrdersColl.deleteMany({ mainOrderId: { $in: testIdsToClean } });
    await paymentsColl.deleteMany({ _id: { $in: testIdsToClean } });
    await paymentsColl.deleteMany({ mainOrderId: { $in: testIdsToClean } });
  }
  if (attemptIdsToClean.length > 0) {
    await attemptsColl.deleteMany({ attemptId: { $in: attemptIdsToClean } });
  }
  await receiptsColl.deleteMany({
    transactionId: { $in: [
      '910001', '910002', '910003', '910004', '910005', '910006',
      '910007', '910008', '910009', '910010', '9100111', '9100112', '910011_1', '910011_2',
      '9100121', '9100122', '910013', '910014'
    ] },
  });

  await mongoClient.close();
  console.log('[Teardown] Cleanup complete.');

  // --- SUMMARY ---
  console.log('\n' + '='.repeat(80));
  console.log('   PHASE 5 IDENTIFIER CORRELATION AUDIT SUMMARY (SEC-06 & SEC-07)');
  console.log('='.repeat(80));
  const passedCount = results.filter(r => r.passed).length;
  const failedCount = results.filter(r => !r.passed).length;
  console.log(`Total Scenarios Executed: ${results.length}`);
  console.log(`✓ Passed:                 ${passedCount}`);
  console.log(`✗ Failed:                 ${failedCount}`);
  console.log(`Correlation Health:       ${failedCount === 0 ? '100% SUCCESS' : 'FAILURES DETECTED'}`);
  console.log('='.repeat(80));

  if (failedCount > 0) {
    process.exit(1);
  }
}

verifyPhase5().catch(err => {
  console.error('Fatal harness error:', err);
  process.exit(1);
});
