import { MongoClient, ObjectId } from 'mongodb';
import * as dotenv from 'dotenv';
import * as path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const MONGO_URI =
  process.env.DB_URL ||
  process.env.DATABASE_URL ||
  process.env.MONGO_URI ||
  'mongodb://localhost:27017/Ecommerce';
const BASE_URL = process.env.APP_URL || 'http://localhost:3000';
const JWT_SECRET = process.env.ACCESS_TOKEN_SECRET || process.env.JWT_SECRET || 'Yossef@mo11';
const HMAC_SECRET = process.env.PAYMOB_HMAC_SECRET || process.env.PAYMOB_HMAC || 'C5C66BE97683DDCEDB9E32DAF3DEBBC2';

interface VerificationResult {
  id: string;
  name: string;
  scenario: string;
  expected: string;
  actual: string;
  status: 'PASSED' | 'FAILED';
  durationMs: number;
}

const results: VerificationResult[] = [];

function recordTest(res: VerificationResult) {
  results.push(res);
  const icon = res.status === 'PASSED' ? '✓ [PASS]' : '✗ [FAIL]';
  console.log(`${icon} [${res.id}] ${res.name}`);
  console.log(`   Scenario: ${res.scenario}`);
  console.log(`   Expected: ${res.expected}`);
  console.log(`   Actual:   ${res.actual} (${res.durationMs}ms)`);
}

async function run() {
  console.log('='.repeat(80));
  console.log('   PAYMOB FINANCIAL EDGE CASES & VERIFICATION REVIEW');
  console.log(`   Timestamp: ${new Date().toISOString()}`);
  console.log('='.repeat(80));

  const client = new MongoClient(MONGO_URI);
  await client.connect();
  const db = client.db();

  const mainOrdersCol = db.collection('mainorders');
  const paymentsCol = db.collection('payments');
  const paymentAttemptsCol = db.collection('paymentattempts');
  const entityOrdersCol = db.collection('entityorders');
  const usersCol = db.collection('users');

  const seededIds: { col: string; id: ObjectId }[] = [];

  try {
    // -------------------------------------------------------------------------
    // TEST 1: Rejection of Unsupported Precision (>2 decimal places) on Initiation
    // -------------------------------------------------------------------------
    {
      const start = Date.now();
      const res = await fetch(`${BASE_URL}/payments/paymob/initiate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount: 150.555, // >2 decimal places!
          orderId: `ORD-PREC-${Date.now()}`,
        }),
      });
      const data = await res.json();
      const passed =
        res.status === 400 &&
        String(data.message).includes('Unsupported monetary precision');

      recordTest({
        id: 'EDGE-01',
        name: 'Monetary Precision Guard (>2 decimal places rejected)',
        scenario: 'Initiating payment with 150.555 EGP (fractional cents attack)',
        expected: 'HTTP 400 Bad Request, message includes "Unsupported monetary precision"',
        actual: `HTTP ${res.status}, message: "${data.message}"`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // -------------------------------------------------------------------------
    // TEST 2: Payment Retry Locked on REQUIRES_MANUAL_REVIEW
    // -------------------------------------------------------------------------
    {
      const start = Date.now();
      const orderNumber = `ORD-LOCKED-${Date.now()}`;
      const orderId = new ObjectId();
      const customerId = new ObjectId();
      const paymentId = new ObjectId();

      await mainOrdersCol.insertOne({
        _id: orderId,
        orderNumber,
        customerId,
        totalAmount: 250,
        status: 'PENDING_PAYMENT',
        idempotencyKey: `ord-idem-2-${Date.now()}-${Math.random()}`,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      seededIds.push({ col: 'mainorders', id: orderId });

      await paymentsCol.insertOne({
        _id: paymentId,
        mainOrderId: orderId,
        customerId,
        amount: 250,
        currency: 'EGP',
        paymentMethod: 'CARD',
        status: 'REQUIRES_MANUAL_REVIEW',
        transactionId: 'TXN-DISCREPANCY-999',
        providerMetadata: {
          requiresManualReview: true,
          reconciliationFailed: true,
          reconciliationReason: 'Price tampering detected',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      seededIds.push({ col: 'payments', id: paymentId });

      const res = await fetch(`${BASE_URL}/payments/paymob/initiate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount: 250,
          orderId: orderNumber,
        }),
      });
      const data = await res.json();
      const passed =
        res.status === 400 &&
        String(data.message).includes('manual financial review');

      recordTest({
        id: 'EDGE-02',
        name: 'Retry Locked on REQUIRES_MANUAL_REVIEW Discrepancy',
        scenario: 'Customer attempts payment retry while order has an unresolved captured transaction',
        expected: 'HTTP 400 Bad Request: retry blocked pending manual review',
        actual: `HTTP ${res.status}, message: "${data.message}"`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // -------------------------------------------------------------------------
    // TEST 3: Payment Retry Locked on Already Paid Order
    // -------------------------------------------------------------------------
    {
      const start = Date.now();
      const orderNumber = `ORD-ALREADYPAID-${Date.now()}`;
      const orderId = new ObjectId();
      const customerId = new ObjectId();

      await mainOrdersCol.insertOne({
        _id: orderId,
        orderNumber,
        customerId,
        totalAmount: 300,
        status: 'PAID',
        idempotencyKey: `ord-idem-3-${Date.now()}-${Math.random()}`,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      seededIds.push({ col: 'mainorders', id: orderId });

      const res = await fetch(`${BASE_URL}/payments/paymob/initiate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount: 300,
          orderId: orderNumber,
        }),
      });
      const data = await res.json();
      const passed =
        res.status === 400 &&
        String(data.message).includes('already been paid');

      recordTest({
        id: 'EDGE-03',
        name: 'Initiation Locked on Already Paid Order',
        scenario: 'Attempting to re-initiate payment session for order with status: PAID',
        expected: 'HTTP 400 Bad Request: Order has already been paid and captured',
        actual: `HTTP ${res.status}, message: "${data.message}"`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // -------------------------------------------------------------------------
    // TEST 4: Reconciliation State Transitions to REQUIRES_MANUAL_REVIEW on Webhook Mismatch
    // -------------------------------------------------------------------------
    {
      const start = Date.now();
      const orderNumber = `ORD-RECON-EDGE-${Date.now()}`;
      const orderId = new ObjectId();
      const customerId = new ObjectId();
      const paymentId = new ObjectId();
      const vendorId = new ObjectId();
      const attemptId = `att_edge_${Date.now()}`;
      const merchantRef = `MO-${orderNumber}-${attemptId}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);

      await mainOrdersCol.insertOne({
        _id: orderId,
        orderNumber,
        customerId,
        totalAmount: 500, // Expected 500.00 EGP (50000 cents)
        status: 'PENDING_PAYMENT',
        idempotencyKey: `ord-idem-4-${Date.now()}-${Math.random()}`,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      seededIds.push({ col: 'mainorders', id: orderId });

      await entityOrdersCol.insertOne({
        _id: new ObjectId(),
        mainOrderId: orderId,
        sellingEntityId: vendorId,
        items: [{ sku: 'SKU-TEST', quantity: 1, unitPrice: 500 }],
        subtotal: 500,
        status: 'PENDING',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await paymentsCol.insertOne({
        _id: paymentId,
        mainOrderId: orderId,
        customerId,
        amount: 500,
        currency: 'EGP',
        paymentMethod: 'CARD',
        status: 'PENDING',
        transactionId: '',
        idempotencyKey: `pay-edge-${Date.now()}`,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      seededIds.push({ col: 'payments', id: paymentId });

      await paymentAttemptsCol.insertOne({
        _id: new ObjectId(),
        paymentId,
        orderId,
        attemptId,
        provider: 'PAYMOB',
        merchantOrderReference: merchantRef,
        amountCents: 50000,
        currency: 'EGP',
        paymentMethod: 'CARD',
        status: 'PENDING',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      // Post underpaid transaction webhook (paid only 20000 cents vs 50000 cents)
      const transaction = {
        amount_cents: 20000, // Underpayment!
        created_at: new Date().toISOString(),
        currency: 'EGP',
        error_occured: false,
        has_parent_transaction: false,
        id: txnId,
        integration_id: Number(process.env.PAYMOB_INTEGRATION_ID_CARD || 6040856),
        is_3d_secure: true,
        is_auth: false,
        is_capture: false,
        is_refunded: false,
        is_standalone_payment: true,
        is_voided: false,
        order: { id: 7771234, merchant_order_id: merchantRef },
        owner: 102938,
        pending: false,
        source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
        success: true,
      };

      const crypto = await import('crypto');
      const hmacSecret = HMAC_SECRET;
      const fields = [
        transaction.amount_cents,
        transaction.created_at,
        transaction.currency,
        transaction.error_occured,
        transaction.has_parent_transaction,
        transaction.id,
        transaction.integration_id,
        transaction.is_3d_secure,
        transaction.is_auth,
        transaction.is_capture,
        transaction.is_refunded,
        transaction.is_standalone_payment,
        transaction.is_voided,
        transaction.order.id,
        transaction.owner,
        transaction.pending,
        transaction.source_data.pan,
        transaction.source_data.sub_type,
        transaction.source_data.type,
        transaction.success,
      ];
      const concatenated = fields.map((f) => (f === undefined || f === null ? '' : String(f))).join('');
      const hmac = crypto.createHmac('sha512', hmacSecret).update(concatenated).digest('hex');

      const webhookRes = await fetch(`${BASE_URL}/payments/webhook/paymob?hmac=${hmac}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ obj: transaction }),
      });
      const webhookData = await webhookRes.json();

      const updatedPayment = await paymentsCol.findOne({ _id: paymentId });
      const updatedOrder = await mainOrdersCol.findOne({ _id: orderId });
      const updatedAttempt = await paymentAttemptsCol.findOne({ attemptId });

      const passed =
        webhookData.status === 'RECONCILIATION_FAILED' &&
        webhookData.mismatchType === 'AMOUNT_MISMATCH' &&
        updatedPayment?.status === 'REQUIRES_MANUAL_REVIEW' &&
        updatedPayment?.providerMetadata?.requiresManualReview === true &&
        updatedAttempt?.status === 'CONFLICT' &&
        updatedOrder?.status === 'PENDING_PAYMENT';

      recordTest({
        id: 'EDGE-04',
        name: 'Captured Mismatch Transitions to REQUIRES_MANUAL_REVIEW & CONFLICT',
        scenario: 'Paymob successfully charges card (success: true) but underpaid 200 EGP vs 500 EGP',
        expected: 'Payment=REQUIRES_MANUAL_REVIEW, Attempt=CONFLICT, Order=PENDING_PAYMENT, requiresManualReview=true',
        actual: `Payment=${updatedPayment?.status}, Attempt=${updatedAttempt?.status}, Order=${updatedOrder?.status}, requiresManualReview=${updatedPayment?.providerMetadata?.requiresManualReview}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // -------------------------------------------------------------------------
    // TEST 5: Active Attempt Correlation on GET /payments/status
    // -------------------------------------------------------------------------
    {
      const start = Date.now();
      const customerId = new ObjectId();
      const orderId = new ObjectId();
      const paymentId = new ObjectId();
      const orderNumber = `ORD-STAT-EDGE-${Date.now()}`;
      const activeAttemptId = `att_active_${Date.now()}`;
      const staleAttemptId = `att_stale_${Date.now()}`;

      // Create Customer User in DB
      await usersCol.insertOne({
        _id: customerId,
        email: `customer-${Date.now()}@example.com`,
        role: 'CUSTOMER',
        createdAt: new Date(),
      });
      seededIds.push({ col: 'users', id: customerId });

      await mainOrdersCol.insertOne({
        _id: orderId,
        orderNumber,
        customerId,
        totalAmount: 185.5,
        status: 'PAID', // Order is fulfilled
        idempotencyKey: `ord-idem-5-${Date.now()}-${Math.random()}`,
        createdAt: new Date(),
      });
      seededIds.push({ col: 'mainorders', id: orderId });

      await paymentsCol.insertOne({
        _id: paymentId,
        mainOrderId: orderId,
        customerId,
        amount: 185.5,
        currency: 'EGP',
        paymentMethod: 'CARD',
        status: 'CAPTURED',
        transactionId: 'TXN-998811',
        idempotencyKey: `pay-idem-5-${Date.now()}`,
        activeAttemptId, // Active attempt is activeAttemptId!
        createdAt: new Date(),
      });
      seededIds.push({ col: 'payments', id: paymentId });

      // Stale attempt record
      await paymentAttemptsCol.insertOne({
        _id: new ObjectId(),
        paymentId,
        orderId,
        attemptId: staleAttemptId,
        provider: 'PAYMOB',
        merchantOrderReference: `MO-${orderNumber}-${staleAttemptId}`,
        amountCents: 18550,
        currency: 'EGP',
        paymentMethod: 'CARD',
        status: 'SUCCESS', // Was marked success in past
        createdAt: new Date(Date.now() - 10000),
      });

      // Active attempt record
      await paymentAttemptsCol.insertOne({
        _id: new ObjectId(),
        paymentId,
        orderId,
        attemptId: activeAttemptId,
        provider: 'PAYMOB',
        merchantOrderReference: `MO-${orderNumber}-${activeAttemptId}`,
        amountCents: 18550,
        currency: 'EGP',
        paymentMethod: 'CARD',
        status: 'SUCCESS',
        createdAt: new Date(),
      });

      // Generate customer JWT token
      const jwt = await import('jsonwebtoken');
      const token = jwt.sign(
        { sub: customerId.toString(), id: customerId.toString(), role: 'CUSTOMER' },
        JWT_SECRET,
      );

      // Query 1: Querying with stale attempt
      const staleRes = await fetch(
        `${BASE_URL}/payments/status/${orderNumber}?attemptId=${staleAttemptId}`,
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      const staleData = await staleRes.json();

      // Query 2: Querying with active attempt
      const activeRes = await fetch(
        `${BASE_URL}/payments/status/${orderNumber}?attemptId=${activeAttemptId}`,
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      const activeData = await activeRes.json();

      const passed =
        staleData.activeAttemptMatched === false &&
        staleData.isPaid === false &&
        activeData.activeAttemptMatched === true &&
        activeData.isPaid === true;

      recordTest({
        id: 'EDGE-05',
        name: 'Payment Status Active Attempt Correlation & Stale Attempt Guard',
        scenario: 'Querying status with stale attemptId vs activeAttemptId',
        expected: 'Stale attempt returns isPaid: false; Active attempt returns isPaid: true',
        actual: `Stale: isPaid=${staleData.isPaid}, activeAttemptMatched=${staleData.activeAttemptMatched}; Active: isPaid=${activeData.isPaid}, activeAttemptMatched=${activeData.activeAttemptMatched}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }
  } finally {
    console.log('[Teardown] Cleaning up test seed documents...');
    for (const item of seededIds) {
      await db.collection(item.col).deleteOne({ _id: item.id });
    }
    await client.close();
  }

  console.log('='.repeat(80));
  console.log('   FINANCIAL EDGE CASES VERIFICATION SUMMARY');
  console.log('='.repeat(80));
  const passedCount = results.filter((r) => r.status === 'PASSED').length;
  console.log(`Total Scenarios: ${results.length}`);
  console.log(`Passed:          ${passedCount}`);
  console.log(`Failed:          ${results.length - passedCount}`);
  console.log(`Success Rate:    ${Math.round((passedCount / results.length) * 100)}%`);
  console.log('='.repeat(80));

  if (passedCount !== results.length) {
    process.exit(1);
  }
}

run().catch((err) => {
  console.error('Verification script crashed:', err);
  process.exit(1);
});
