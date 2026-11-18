import * as dotenv from 'dotenv';
import * as path from 'path';
import * as crypto from 'crypto';
import * as jwt from 'jsonwebtoken';
import mongoose, { Types } from 'mongoose';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

import {
  computeAlphabeticalQueryHmac,
  computeStandard20FieldHmac,
} from '../src/shared/payment/crypto/paymob-crypto.util';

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

async function runPhase3Verification() {
  console.log('================================================================================');
  console.log('   PHASE 3 REDIRECT SEPARATION & AUTHORITATIVE POST FLOW (SEC-03)');
  console.log(`   Timestamp: ${new Date().toISOString()}`);
  console.log('================================================================================\n');

  const hmacSecret =
    process.env.PAYMOB_HMAC_SECRET || process.env.PAYMOB_HMAC || 'mock_hmac_secret';
  const mongoUri = process.env.DB_URL;

  if (!mongoUri) {
    console.error('Missing DB_URL in environment');
    process.exit(1);
  }

  console.log('[Setup] Connecting to MongoDB to seed and verify database state...');
  await mongoose.connect(mongoUri);
  const db = mongoose.connection.db;
  if (!db) {
    throw new Error('Database connection failed');
  }

  const mainOrdersCol = db.collection('mainorders');
  const entityOrdersCol = db.collection('entityorders');
  const paymentsCol = db.collection('payments');
  const paymentAttemptsCol = db.collection('paymentattempts');
  const usersCol = db.collection('users');

  // Track created IDs for strict cleanup
  const createdMainOrderIds: Types.ObjectId[] = [];
  const createdPaymentIds: Types.ObjectId[] = [];
  const createdEntityOrderIds: Types.ObjectId[] = [];
  const createdPaymentAttemptIds: Types.ObjectId[] = [];
  const createdUserIds: Types.ObjectId[] = [];

  const configuredCardInt = Number(
    process.env.PAYMOB_INTEGRATION_ID_CARD || process.env.PAYMOB_INTEGRATION_ID || '6040856',
  );

  async function seedOrderAndPayment(opts: {
    orderNumber: string;
    totalAmount: number;
    initialMainStatus?: string;
    initialPaymentStatus?: string;
  }) {
    const mainOrderId = new Types.ObjectId();
    const customerId = new Types.ObjectId();
    const vendorId = new Types.ObjectId();
    const paymentId = new Types.ObjectId();
    const entityOrderId = new Types.ObjectId();

    await mainOrdersCol.insertOne({
      _id: mainOrderId,
      orderNumber: opts.orderNumber,
      customerId,
      subtotal: 280,
      shippingFee: 50,
      tax: 20,
      totalAmount: opts.totalAmount,
      discountAmount: 0,
      status: opts.initialMainStatus || 'PENDING_PAYMENT',
      idempotencyKey: `ord-idem-${Date.now()}-${Math.random()}`,
      shippingAddress: '123 Test St, Cairo, Egypt',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    createdMainOrderIds.push(mainOrderId);

    await entityOrdersCol.insertOne({
      _id: entityOrderId,
      mainOrderId,
      sellingEntityId: vendorId,
      items: [
        {
          productId: new Types.ObjectId(),
          variantId: new Types.ObjectId(),
          sku: `SKU-${Date.now()}`,
          name: 'Redirect Audit Item',
          quantity: 1,
          unitPrice: 280,
          totalPrice: 280,
        },
      ],
      subtotal: 280,
      discountAmount: 0,
      status: opts.initialMainStatus === 'PAID' ? 'CONFIRMED' : 'PENDING',
      statusHistory: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    createdEntityOrderIds.push(entityOrderId);

    await paymentsCol.insertOne({
      _id: paymentId,
      mainOrderId,
      customerId,
      amount: opts.totalAmount,
      currency: 'EGP',
      paymentMethod: 'CARD',
      status: opts.initialPaymentStatus || 'PENDING',
      transactionId: '',
      idempotencyKey: `pay-idem-${Date.now()}-${Math.random()}`,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    createdPaymentIds.push(paymentId);

    return { mainOrderId, customerId, vendorId, paymentId, entityOrderId };
  }

  try {
    // =========================================================================
    // SCENARIO 1: GET with Valid HMAC (Must Render Safe HTML, Zero Mutation)
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `ORD-P3-SC1-${Date.now()}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);
      const seed = await seedOrderAndPayment({ orderNumber, totalAmount: 350.0 });

      const queryParams: Record<string, string> = {
        amount_cents: '35000',
        currency: 'EGP',
        id: String(txnId),
        integration_id: String(configuredCardInt),
        merchant_order_id: `${orderNumber}_${Date.now()}`,
        order: '888001',
        pending: 'false',
        success: 'true',
      };
      const hmac = computeAlphabeticalQueryHmac(queryParams, hmacSecret);
      const queryString = new URLSearchParams({ ...queryParams, hmac }).toString();

      const res = await fetch(`http://localhost:3000/payments/webhook/paymob?${queryString}`, {
        method: 'GET',
      });
      const html = await res.text();

      const orderInDb = await mainOrdersCol.findOne({ _id: seed.mainOrderId });
      const paymentInDb = await paymentsCol.findOne({ _id: seed.paymentId });
      const subOrderInDb = await entityOrdersCol.findOne({ _id: seed.entityOrderId });

      const passed =
        res.status === 200 &&
        html.includes('isAuthoritative: false') &&
        orderInDb?.status === 'PENDING_PAYMENT' &&
        paymentInDb?.status === 'PENDING' &&
        subOrderInDb?.status === 'PENDING';

      recordTest({
        id: 'SEC03-SC01',
        name: 'GET with Valid HMAC Zero-Mutation Immunity',
        scenario: 'Browser GET with valid signed HMAC arrives; assert zero financial mutations occur',
        expected: 'HTTP 200, isAuthoritative:false, MainOrder=PENDING_PAYMENT, Payment=PENDING, SubOrder=PENDING',
        actual: `HTTP ${res.status}, MainOrder=${orderInDb?.status}, Payment=${paymentInDb?.status}, SubOrder=${subOrderInDb?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // =========================================================================
    // SCENARIO 2: GET with Invalid HMAC (Must Reject 401, Zero Mutation)
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `ORD-P3-SC2-${Date.now()}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);
      const seed = await seedOrderAndPayment({ orderNumber, totalAmount: 350.0 });

      const queryParams: Record<string, string> = {
        amount_cents: '35000',
        currency: 'EGP',
        id: String(txnId),
        merchant_order_id: `${orderNumber}_${Date.now()}`,
        success: 'true',
        hmac: 'f'.repeat(128), // Invalid forged signature
      };
      const queryString = new URLSearchParams(queryParams).toString();

      const res = await fetch(`http://localhost:3000/payments/webhook/paymob?${queryString}`, {
        method: 'GET',
      });

      const orderInDb = await mainOrdersCol.findOne({ _id: seed.mainOrderId });
      const paymentInDb = await paymentsCol.findOne({ _id: seed.paymentId });

      const passed =
        res.status === 401 &&
        orderInDb?.status === 'PENDING_PAYMENT' &&
        paymentInDb?.status === 'PENDING';

      recordTest({
        id: 'SEC03-SC02',
        name: 'GET with Invalid HMAC Rejection',
        scenario: 'Browser GET with tampered/invalid HMAC; assert HTTP 401 and zero mutation',
        expected: 'HTTP 401, MainOrder=PENDING_PAYMENT, Payment=PENDING',
        actual: `HTTP ${res.status}, MainOrder=${orderInDb?.status}, Payment=${paymentInDb?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // =========================================================================
    // SCENARIO 3: GET without HMAC (Must Reject 401, Zero Mutation)
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `ORD-P3-SC3-${Date.now()}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);
      const seed = await seedOrderAndPayment({ orderNumber, totalAmount: 350.0 });

      const queryParams: Record<string, string> = {
        amount_cents: '35000',
        id: String(txnId),
        merchant_order_id: `${orderNumber}_${Date.now()}`,
        success: 'true',
      };
      const queryString = new URLSearchParams(queryParams).toString();

      const res = await fetch(`http://localhost:3000/payments/webhook/paymob?${queryString}`, {
        method: 'GET',
      });

      const orderInDb = await mainOrdersCol.findOne({ _id: seed.mainOrderId });

      const passed = res.status === 401 && orderInDb?.status === 'PENDING_PAYMENT';

      recordTest({
        id: 'SEC03-SC03',
        name: 'GET without HMAC Rejection',
        scenario: 'Browser GET with missing HMAC; assert HTTP 401 and zero mutation',
        expected: 'HTTP 401, MainOrder=PENDING_PAYMENT',
        actual: `HTTP ${res.status}, MainOrder=${orderInDb?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // =========================================================================
    // SCENARIO 4: GET with Forged success=true
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `ORD-P3-SC4-${Date.now()}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);
      const seed = await seedOrderAndPayment({ orderNumber, totalAmount: 350.0 });

      const queryParams: Record<string, string> = {
        amount_cents: '35000',
        currency: 'EGP',
        id: String(txnId),
        integration_id: String(configuredCardInt),
        merchant_order_id: `${orderNumber}_${Date.now()}`,
        order: '888004',
        pending: 'false',
        success: 'true', // Attacker sends success=true
      };
      const hmac = computeAlphabeticalQueryHmac(queryParams, hmacSecret);
      const queryString = new URLSearchParams({ ...queryParams, hmac }).toString();

      await fetch(`http://localhost:3000/payments/webhook/paymob?${queryString}`, {
        method: 'GET',
      });

      const orderInDb = await mainOrdersCol.findOne({ _id: seed.mainOrderId });
      const paymentInDb = await paymentsCol.findOne({ _id: seed.paymentId });

      const passed =
        orderInDb?.status === 'PENDING_PAYMENT' && paymentInDb?.status === 'PENDING';

      recordTest({
        id: 'SEC03-SC04',
        name: 'GET Forged success=true Exploitation Defense',
        scenario: 'Attacker sends GET with success=true on unpaid order',
        expected: 'MainOrder remains PENDING_PAYMENT, Payment remains PENDING',
        actual: `MainOrder=${orderInDb?.status}, Payment=${paymentInDb?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // =========================================================================
    // SCENARIO 5: GET with Forged Transaction ID
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `ORD-P3-SC5-${Date.now()}`;
      const seed = await seedOrderAndPayment({ orderNumber, totalAmount: 350.0 });

      const queryParams: Record<string, string> = {
        amount_cents: '35000',
        currency: 'EGP',
        id: '999999999_FORGED', // Arbitrary transaction ID
        integration_id: String(configuredCardInt),
        merchant_order_id: `${orderNumber}_${Date.now()}`,
        order: '888005',
        pending: 'false',
        success: 'true',
      };
      const hmac = computeAlphabeticalQueryHmac(queryParams, hmacSecret);
      const queryString = new URLSearchParams({ ...queryParams, hmac }).toString();

      await fetch(`http://localhost:3000/payments/webhook/paymob?${queryString}`, {
        method: 'GET',
      });

      const paymentInDb = await paymentsCol.findOne({ _id: seed.paymentId });
      const passed = paymentInDb?.transactionId === '' && paymentInDb?.status === 'PENDING';

      recordTest({
        id: 'SEC03-SC05',
        name: 'GET Forged Transaction ID Isolation',
        scenario: 'Attacker supplies forged transactionId on GET; assert no DB association',
        expected: 'Payment transactionId remains empty, status=PENDING',
        actual: `transactionId="${paymentInDb?.transactionId}", status=${paymentInDb?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // =========================================================================
    // SCENARIO 6: GET with Forged Amount (1 Cent Attack)
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `ORD-P3-SC6-${Date.now()}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);
      const seed = await seedOrderAndPayment({ orderNumber, totalAmount: 350.0 });

      const queryParams: Record<string, string> = {
        amount_cents: '1', // 1 cent
        currency: 'EGP',
        id: String(txnId),
        integration_id: String(configuredCardInt),
        merchant_order_id: `${orderNumber}_${Date.now()}`,
        order: '888006',
        pending: 'false',
        success: 'true',
      };
      const hmac = computeAlphabeticalQueryHmac(queryParams, hmacSecret);
      const queryString = new URLSearchParams({ ...queryParams, hmac }).toString();

      await fetch(`http://localhost:3000/payments/webhook/paymob?${queryString}`, {
        method: 'GET',
      });

      const orderInDb = await mainOrdersCol.findOne({ _id: seed.mainOrderId });
      const paymentInDb = await paymentsCol.findOne({ _id: seed.paymentId });

      const passed =
        orderInDb?.status === 'PENDING_PAYMENT' && paymentInDb?.status === 'PENDING';

      recordTest({
        id: 'SEC03-SC06',
        name: 'GET Forged Amount Immunity',
        scenario: 'Attacker passes 1 cent on GET; assert zero mutation and no failure side-effects',
        expected: 'MainOrder=PENDING_PAYMENT, Payment=PENDING',
        actual: `MainOrder=${orderInDb?.status}, Payment=${paymentInDb?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // =========================================================================
    // SCENARIO 7: GET with Forged Merchant Order ID
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `ORD-P3-SC7-${Date.now()}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);
      const seed = await seedOrderAndPayment({ orderNumber, totalAmount: 350.0 });

      const queryParams: Record<string, string> = {
        amount_cents: '35000',
        currency: 'EGP',
        id: String(txnId),
        integration_id: String(configuredCardInt),
        merchant_order_id: `ORD-SOMEONE-ELSES-ORDER_${Date.now()}`,
        order: '888007',
        pending: 'false',
        success: 'true',
      };
      const hmac = computeAlphabeticalQueryHmac(queryParams, hmacSecret);
      const queryString = new URLSearchParams({ ...queryParams, hmac }).toString();

      await fetch(`http://localhost:3000/payments/webhook/paymob?${queryString}`, {
        method: 'GET',
      });

      const orderInDb = await mainOrdersCol.findOne({ _id: seed.mainOrderId });
      const passed = orderInDb?.status === 'PENDING_PAYMENT';

      recordTest({
        id: 'SEC03-SC07',
        name: 'GET Forged Merchant Order ID Isolation',
        scenario: 'GET references someone else’s order; assert zero cross-order mutation',
        expected: 'MainOrder status=PENDING_PAYMENT',
        actual: `MainOrder status=${orderInDb?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // =========================================================================
    // SCENARIO 8: Repeated GET Requests (Replay Attack)
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `ORD-P3-SC8-${Date.now()}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);
      const seed = await seedOrderAndPayment({ orderNumber, totalAmount: 350.0 });

      const queryParams: Record<string, string> = {
        amount_cents: '35000',
        currency: 'EGP',
        id: String(txnId),
        integration_id: String(configuredCardInt),
        merchant_order_id: `${orderNumber}_${Date.now()}`,
        order: '888008',
        pending: 'false',
        success: 'true',
      };
      const hmac = computeAlphabeticalQueryHmac(queryParams, hmacSecret);
      const queryString = new URLSearchParams({ ...queryParams, hmac }).toString();

      // Fire 5 repeated GET requests in loop
      for (let i = 0; i < 5; i++) {
        await fetch(`http://localhost:3000/payments/webhook/paymob?${queryString}`, {
          method: 'GET',
        });
      }

      const orderInDb = await mainOrdersCol.findOne({ _id: seed.mainOrderId });
      const paymentInDb = await paymentsCol.findOne({ _id: seed.paymentId });

      const passed =
        orderInDb?.status === 'PENDING_PAYMENT' && paymentInDb?.status === 'PENDING';

      recordTest({
        id: 'SEC03-SC08',
        name: 'Repeated GET Requests Replay Immunity',
        scenario: '5 consecutive repeated GET requests executed; assert zero mutations',
        expected: '5 repetitions produce zero mutations (MainOrder=PENDING_PAYMENT)',
        actual: `MainOrder=${orderInDb?.status}, Payment=${paymentInDb?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // =========================================================================
    // SCENARIO 9: Browser Refresh on Redirect URL
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `ORD-P3-SC9-${Date.now()}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);
      const seed = await seedOrderAndPayment({ orderNumber, totalAmount: 350.0 });

      const queryParams: Record<string, string> = {
        amount_cents: '35000',
        currency: 'EGP',
        id: String(txnId),
        integration_id: String(configuredCardInt),
        merchant_order_id: `${orderNumber}_${Date.now()}`,
        order: '888009',
        pending: 'false',
        success: 'true',
      };
      const hmac = computeAlphabeticalQueryHmac(queryParams, hmacSecret);
      const queryString = new URLSearchParams({ ...queryParams, hmac }).toString();

      // First visit
      const res1 = await fetch(`http://localhost:3000/payments/webhook/paymob?${queryString}`, {
        method: 'GET',
      });
      // User presses refresh (F5)
      const res2 = await fetch(`http://localhost:3000/payments/webhook/paymob?${queryString}`, {
        method: 'GET',
      });

      const orderInDb = await mainOrdersCol.findOne({ _id: seed.mainOrderId });
      const passed =
        res1.status === 200 &&
        res2.status === 200 &&
        orderInDb?.status === 'PENDING_PAYMENT';

      recordTest({
        id: 'SEC03-SC09',
        name: 'Browser Refresh Resilience',
        scenario: 'User presses refresh on redirect URL; assert zero side-effects',
        expected: 'HTTP 200 on both, MainOrder status remains PENDING_PAYMENT',
        actual: `HTTP ${res1.status}/${res2.status}, MainOrder=${orderInDb?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // =========================================================================
    // SCENARIO 10: Simulated Crawler or Link Scanner
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `ORD-P3-SC10-${Date.now()}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);
      const seed = await seedOrderAndPayment({ orderNumber, totalAmount: 350.0 });

      const queryParams: Record<string, string> = {
        amount_cents: '35000',
        currency: 'EGP',
        id: String(txnId),
        integration_id: String(configuredCardInt),
        merchant_order_id: `${orderNumber}_${Date.now()}`,
        order: '888010',
        pending: 'false',
        success: 'true',
      };
      const hmac = computeAlphabeticalQueryHmac(queryParams, hmacSecret);
      const queryString = new URLSearchParams({ ...queryParams, hmac }).toString();

      const res = await fetch(`http://localhost:3000/payments/webhook/paymob?${queryString}`, {
        method: 'GET',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
        },
      });

      const orderInDb = await mainOrdersCol.findOne({ _id: seed.mainOrderId });
      const passed = res.status === 200 && orderInDb?.status === 'PENDING_PAYMENT';

      recordTest({
        id: 'SEC03-SC10',
        name: 'Simulated Crawler / Link Scanner Safety',
        scenario: 'Web crawler hits GET callback URL; assert zero financial side-effects',
        expected: 'HTTP 200, MainOrder status remains PENDING_PAYMENT',
        actual: `HTTP ${res.status}, MainOrder=${orderInDb?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // =========================================================================
    // SCENARIO 11: GET for Pending Payment Leaves it Pending
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `ORD-P3-SC11-${Date.now()}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);
      const seed = await seedOrderAndPayment({
        orderNumber,
        totalAmount: 350.0,
        initialMainStatus: 'PENDING_PAYMENT',
        initialPaymentStatus: 'PENDING',
      });

      const queryParams: Record<string, string> = {
        amount_cents: '35000',
        currency: 'EGP',
        id: String(txnId),
        integration_id: String(configuredCardInt),
        merchant_order_id: `${orderNumber}_${Date.now()}`,
        order: '888011',
        pending: 'true', // Ongoing 3DS
        success: 'false',
      };
      const hmac = computeAlphabeticalQueryHmac(queryParams, hmacSecret);
      const queryString = new URLSearchParams({ ...queryParams, hmac }).toString();

      await fetch(`http://localhost:3000/payments/webhook/paymob?${queryString}`, {
        method: 'GET',
      });

      const orderInDb = await mainOrdersCol.findOne({ _id: seed.mainOrderId });
      const paymentInDb = await paymentsCol.findOne({ _id: seed.paymentId });

      const passed =
        orderInDb?.status === 'PENDING_PAYMENT' && paymentInDb?.status === 'PENDING';

      recordTest({
        id: 'SEC03-SC11',
        name: 'GET for Pending Payment Integrity',
        scenario: 'GET arrives with pending=true; assert Payment & MainOrder remain PENDING',
        expected: 'MainOrder=PENDING_PAYMENT, Payment=PENDING (Not failed prematurely)',
        actual: `MainOrder=${orderInDb?.status}, Payment=${paymentInDb?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // =========================================================================
    // SCENARIO 12: GET for Already Paid Order Leaves it Paid Without Double Credit
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `ORD-P3-SC12-${Date.now()}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);
      const seed = await seedOrderAndPayment({
        orderNumber,
        totalAmount: 350.0,
        initialMainStatus: 'PAID',
        initialPaymentStatus: 'CAPTURED',
      });

      const queryParams: Record<string, string> = {
        amount_cents: '35000',
        currency: 'EGP',
        id: String(txnId),
        integration_id: String(configuredCardInt),
        merchant_order_id: `${orderNumber}_${Date.now()}`,
        order: '888012',
        pending: 'false',
        success: 'true',
      };
      const hmac = computeAlphabeticalQueryHmac(queryParams, hmacSecret);
      const queryString = new URLSearchParams({ ...queryParams, hmac }).toString();

      const res = await fetch(`http://localhost:3000/payments/webhook/paymob?${queryString}`, {
        method: 'GET',
      });

      const orderInDb = await mainOrdersCol.findOne({ _id: seed.mainOrderId });
      const paymentInDb = await paymentsCol.findOne({ _id: seed.paymentId });

      const passed =
        res.status === 200 &&
        orderInDb?.status === 'PAID' &&
        paymentInDb?.status === 'CAPTURED';

      recordTest({
        id: 'SEC03-SC12',
        name: 'GET for Already Paid Order Safety',
        scenario: 'GET hits an already PAID order; assert safe HTML and state remains intact',
        expected: 'HTTP 200, MainOrder stays PAID, Payment stays CAPTURED (No double credit)',
        actual: `HTTP ${res.status}, MainOrder=${orderInDb?.status}, Payment=${paymentInDb?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // =========================================================================
    // SCENARIO 13: Authoritative POST Webhook Completes Legitimate Payment
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `ORD-P3-SC13-${Date.now()}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);
      const seed = await seedOrderAndPayment({ orderNumber, totalAmount: 350.0 });

      // Step 1: User visits GET redirect first (simulating browser finishing before webhook)
      const queryParams: Record<string, string> = {
        amount_cents: '35000',
        currency: 'EGP',
        id: String(txnId),
        integration_id: String(configuredCardInt),
        merchant_order_id: `${orderNumber}_${Date.now()}`,
        order: '888013',
        pending: 'false',
        success: 'true',
      };
      const getHmac = computeAlphabeticalQueryHmac(queryParams, hmacSecret);
      await fetch(
        `http://localhost:3000/payments/webhook/paymob?${new URLSearchParams({ ...queryParams, hmac: getHmac }).toString()}`,
        { method: 'GET' },
      );

      // Verify GET did NOT fulfill order
      const orderAfterGet = await mainOrdersCol.findOne({ _id: seed.mainOrderId });
      const paymentAfterGet = await paymentsCol.findOne({ _id: seed.paymentId });
      const getDidNotFulfill =
        orderAfterGet?.status === 'PENDING_PAYMENT' && paymentAfterGet?.status === 'PENDING';

      // Step 2: Paymob server-to-server POST Webhook arrives
      const postTransaction = {
        amount_cents: 35000,
        created_at: new Date().toISOString(),
        currency: 'EGP',
        error_occured: false,
        has_parent_transaction: false,
        id: txnId,
        integration_id: configuredCardInt,
        is_3d_secure: true,
        is_auth: false,
        is_capture: false,
        is_refunded: false,
        is_standalone_payment: true,
        is_voided: false,
        order: { id: 888013, merchant_order_id: `${orderNumber}_${Date.now()}` },
        owner: 102938,
        pending: false,
        source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
        success: true,
      };

      const postHmac = computeStandard20FieldHmac(postTransaction, hmacSecret);

      const postRes = await fetch(
        `http://localhost:3000/payments/webhook/paymob?hmac=${postHmac}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ obj: postTransaction }),
        },
      );
      const postData = await postRes.json();

      const orderAfterPost = await mainOrdersCol.findOne({ _id: seed.mainOrderId });
      const paymentAfterPost = await paymentsCol.findOne({ _id: seed.paymentId });
      const subOrderAfterPost = await entityOrdersCol.findOne({ _id: seed.entityOrderId });

      const passed =
        getDidNotFulfill &&
        postRes.status === 200 &&
        postData.status === 'PROCESSED_SUCCESS' &&
        orderAfterPost?.status === 'PAID' &&
        paymentAfterPost?.status === 'CAPTURED' &&
        subOrderAfterPost?.status === 'CONFIRMED';

      recordTest({
        id: 'SEC03-SC13',
        name: 'Authoritative POST Webhook Completes Legitimate Payment',
        scenario: 'GET callback visited first (unfulfilled), followed by authoritative POST webhook fulfillment',
        expected: 'GET does not fulfill; POST completes: MainOrder=PAID, Payment=CAPTURED, SubOrder=CONFIRMED',
        actual: `GET status=${orderAfterGet?.status}; POST status=${postData.status}, MainOrder=${orderAfterPost?.status}, Payment=${paymentAfterPost?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // =========================================================================
    // SCENARIO 14: Authoritative Status Endpoint Query (SEC-03 API Contract)
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `ORD-P3-SC14-${Date.now()}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);
      const seed = await seedOrderAndPayment({ orderNumber, totalAmount: 250.0 });
      const attemptId = `att_p3_sc14_${Date.now()}`;
      const attemptObjectId = new Types.ObjectId();

      await paymentAttemptsCol.insertOne({
        _id: attemptObjectId,
        attemptId,
        orderId: seed.mainOrderId,
        paymentId: seed.paymentId,
        provider: 'paymob',
        status: 'PENDING',
        amountCents: 25000,
        currency: 'EGP',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      createdPaymentAttemptIds.push(attemptObjectId);

      // Check unauthenticated query is rejected with HTTP 401
      const unauthRes = await fetch(
        `http://localhost:3000/payments/status/${orderNumber}?attemptId=${attemptId}`,
      );
      const unauthBlocked = unauthRes.status === 401;

      // Seed user and sign JWT token for authorized customer inquiry
      const userId = seed.customerId;
      await usersCol.insertOne({
        _id: userId,
        email: `cust-${orderNumber}@test.com`,
        roles: ['customer'],
        tokenVersion: 1,
        createdAt: new Date(),
      });
      createdUserIds.push(userId);

      const token = jwt.sign(
        { sub: seed.customerId.toString(), id: seed.customerId.toString(), roles: ['customer'], tokenVersion: 1 },
        process.env.ACCESS_TOKEN_SECRET || 'Yossef@mo11',
        { expiresIn: '1h' },
      );

      // Test missing attemptId is rejected with HTTP 400
      const missingAttemptRes = await fetch(
        `http://localhost:3000/payments/status/${orderNumber}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      const missingAttemptBlocked = missingAttemptRes.status === 400;

      // Before POST webhook (authenticated with attemptId)
      const statusResBefore = await fetch(
        `http://localhost:3000/payments/status/${orderNumber}?attemptId=${attemptId}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      const statusDataBefore = await statusResBefore.json();

      // Send authoritative POST webhook
      const postTransaction = {
        amount_cents: 25000,
        created_at: new Date().toISOString(),
        currency: 'EGP',
        error_occured: false,
        has_parent_transaction: false,
        id: txnId,
        integration_id: configuredCardInt,
        is_3d_secure: true,
        is_auth: false,
        is_capture: false,
        is_refunded: false,
        is_standalone_payment: true,
        is_voided: false,
        order: { id: 888014, merchant_order_id: `${orderNumber}_${attemptId}` },
        owner: 102938,
        pending: false,
        source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
        success: true,
      };
      const postHmac = computeStandard20FieldHmac(postTransaction, hmacSecret);
      await fetch(`http://localhost:3000/payments/webhook/paymob?hmac=${postHmac}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ obj: postTransaction }),
      });

      // After POST webhook (authenticated with attemptId)
      const statusResAfter = await fetch(
        `http://localhost:3000/payments/status/${orderNumber}?attemptId=${attemptId}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      const statusDataAfter = await statusResAfter.json();

      const passed =
        unauthBlocked &&
        missingAttemptBlocked &&
        statusDataBefore.isPaid === false &&
        statusDataBefore.paymentStatus === 'PENDING' &&
        statusDataBefore.activeAttemptMatched === true &&
        statusDataAfter.isPaid === true &&
        statusDataAfter.paymentStatus === 'CAPTURED' &&
        statusDataAfter.orderStatus === 'PAID' &&
        statusDataAfter.activeAttemptMatched === true;

      recordTest({
        id: 'SEC03-SC14',
        name: 'Authoritative Payment Status Endpoint Query',
        scenario: 'Query /payments/status/:orderNumber before and after authoritative POST webhook',
        expected: 'Missing attemptId: HTTP 400. Unauth: HTTP 401. Before: isPaid=false. After: isPaid=true, paymentStatus=CAPTURED, orderStatus=PAID',
        actual: `Unauth=${unauthRes.status}, MissingAttempt=${missingAttemptRes.status}. Before: isPaid=${statusDataBefore.isPaid}. After: isPaid=${statusDataAfter.isPaid}, status=${statusDataAfter.paymentStatus}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

  } finally {
    console.log('\n[Teardown] Cleaning up seeded test documents from MongoDB...');
    if (createdMainOrderIds.length > 0) {
      await mainOrdersCol.deleteMany({ _id: { $in: createdMainOrderIds } });
    }
    if (createdEntityOrderIds.length > 0) {
      await entityOrdersCol.deleteMany({ _id: { $in: createdEntityOrderIds } });
    }
    if (createdPaymentIds.length > 0) {
      await paymentsCol.deleteMany({ _id: { $in: createdPaymentIds } });
    }
    if (createdPaymentAttemptIds.length > 0) {
      await paymentAttemptsCol.deleteMany({ _id: { $in: createdPaymentAttemptIds } });
    }
    if (createdUserIds.length > 0) {
      await usersCol.deleteMany({ _id: { $in: createdUserIds } });
    }
    await mongoose.disconnect();
    console.log('[Teardown] Cleanup complete and MongoDB disconnected.');
  }

  // Summary
  console.log('\n================================================================================');
  console.log('   PHASE 3 REDIRECT SEPARATION AUDIT SUMMARY (SEC-03)');
  console.log('================================================================================');
  const total = results.length;
  const passed = results.filter((r) => r.status === 'PASSED').length;
  const failed = results.filter((r) => r.status === 'FAILED').length;
  console.log(`Total Scenarios Executed: ${total}`);
  console.log(`✓ Passed:                 ${passed}`);
  console.log(`✗ Failed:                 ${failed}`);
  console.log(`Separation Health:        ${((passed / total) * 100).toFixed(0)}% SUCCESS`);
  console.log('================================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runPhase3Verification().catch((err) => {
  console.error('Fatal verification error:', err);
  process.exit(1);
});
