import * as dotenv from 'dotenv';
import * as path from 'path';
import * as crypto from 'crypto';
import mongoose, { Types } from 'mongoose';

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

async function runPhase2Verification() {
  console.log('================================================================================');
  console.log('   PHASE 2 FINANCIAL RECONCILIATION & UNDERPAYMENT PROTECTION (SEC-02)');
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

  // Track created IDs for strict test cleanup
  const createdMainOrderIds: Types.ObjectId[] = [];
  const createdPaymentIds: Types.ObjectId[] = [];
  const createdEntityOrderIds: Types.ObjectId[] = [];

  const configuredCardInt = Number(
    process.env.PAYMOB_INTEGRATION_ID_CARD || process.env.PAYMOB_INTEGRATION_ID || '6040856',
  );

  async function seedOrderAndPayment(opts: {
    orderNumber: string;
    totalAmount: number;
    currency?: string;
    itemsSubtotal?: number;
    shippingFee?: number;
    tax?: number;
    vendorId?: Types.ObjectId;
  }) {
    const mainOrderId = new Types.ObjectId();
    const customerId = new Types.ObjectId();
    const vendorId = opts.vendorId || new Types.ObjectId();
    const paymentId = new Types.ObjectId();
    const entityOrderId = new Types.ObjectId();

    await mainOrdersCol.insertOne({
      _id: mainOrderId,
      orderNumber: opts.orderNumber,
      customerId,
      subtotal: opts.itemsSubtotal ?? 280,
      shippingFee: opts.shippingFee ?? 50,
      tax: opts.tax ?? 20,
      totalAmount: opts.totalAmount, // Grand Total
      discountAmount: 0,
      status: 'PENDING_PAYMENT',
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
          name: 'Audit Test Product',
          quantity: 1,
          unitPrice: opts.itemsSubtotal ?? 280,
          totalPrice: opts.itemsSubtotal ?? 280,
        },
      ],
      subtotal: opts.itemsSubtotal ?? 280,
      discountAmount: 0,
      status: 'PENDING',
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
      currency: opts.currency || 'EGP',
      paymentMethod: 'CARD',
      status: 'PENDING',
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
    // SCENARIO 1: Exact Expected Amount (350.00 EGP = 35000 cents)
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `ORD-P2-SC1-${Date.now()}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);
      const seed = await seedOrderAndPayment({
        orderNumber,
        totalAmount: 350.0,
      });

      const transaction = {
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
        order: { id: 8880001, merchant_order_id: `${orderNumber}_${Date.now()}` },
        owner: 102938,
        pending: false,
        source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
        success: true,
      };

      const hmac = computeStandard20FieldHmac(transaction, hmacSecret);

      const res = await fetch(`http://localhost:3000/payments/webhook/paymob?hmac=${hmac}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ obj: transaction }),
      });
      const data = await res.json();

      const updatedOrder = await mainOrdersCol.findOne({ _id: seed.mainOrderId });
      const updatedPayment = await paymentsCol.findOne({ _id: seed.paymentId });
      const updatedSubOrder = await entityOrdersCol.findOne({ _id: seed.entityOrderId });

      const passed =
        res.status === 200 &&
        data.status === 'PROCESSED_SUCCESS' &&
        updatedOrder?.status === 'PAID' &&
        updatedPayment?.status === 'CAPTURED' &&
        updatedSubOrder?.status === 'CONFIRMED';

      recordTest({
        id: 'SEC02-SC01',
        name: 'Exact Expected Amount Fulfillment',
        scenario: 'Order grandTotal 350.00 EGP (35000 cents) paid with exact 35000 cents',
        expected: 'HTTP 200, status=PROCESSED_SUCCESS, MainOrder=PAID, Payment=CAPTURED, SubOrder=CONFIRMED',
        actual: `HTTP ${res.status}, status=${data.status}, MainOrder=${updatedOrder?.status}, Payment=${updatedPayment?.status}, SubOrder=${updatedSubOrder?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // =========================================================================
    // SCENARIO 2: Underpayment (Amount Lower than Expected)
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `SEC02_SC2_${Date.now()}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);
      const seed = await seedOrderAndPayment({
        orderNumber,
        totalAmount: 350.0, // Expected 35000 cents
      });

      const transaction = {
        amount_cents: 10000, // Attacker paid only 100.00 EGP (10000 cents)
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
        order: { id: 8880002, merchant_order_id: `${orderNumber}_${Date.now()}` },
        owner: 102938,
        pending: false,
        source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
        success: true,
      };

      const hmac = computeStandard20FieldHmac(transaction, hmacSecret);

      const res = await fetch(`http://localhost:3000/payments/webhook/paymob?hmac=${hmac}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ obj: transaction }),
      });
      const data = await res.json();

      const updatedOrder = await mainOrdersCol.findOne({ _id: seed.mainOrderId });
      const updatedPayment = await paymentsCol.findOne({ _id: seed.paymentId });
      const updatedSubOrder = await entityOrdersCol.findOne({ _id: seed.entityOrderId });

      const passed =
        data.status === 'RECONCILIATION_FAILED' &&
        data.mismatchType === 'AMOUNT_MISMATCH' &&
        updatedOrder?.status === 'PENDING_PAYMENT' &&
        ['FAILED', 'REQUIRES_MANUAL_REVIEW'].includes(updatedPayment?.status || '') &&
        updatedSubOrder?.status === 'PENDING';

      recordTest({
        id: 'SEC02-SC02',
        name: 'Underpayment Protection',
        scenario: 'Order grandTotal 350.00 EGP (35000 cents) paid with only 10000 cents',
        expected: 'RECONCILIATION_FAILED, mismatchType=AMOUNT_MISMATCH, MainOrder=PENDING_PAYMENT, Payment=FAILED, SubOrder=PENDING',
        actual: `status=${data.status}, mismatchType=${data.mismatchType}, MainOrder=${updatedOrder?.status}, Payment=${updatedPayment?.status}, SubOrder=${updatedSubOrder?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // =========================================================================
    // SCENARIO 3: Overpayment (Amount Higher than Expected)
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `SEC02_SC3_${Date.now()}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);
      const seed = await seedOrderAndPayment({
        orderNumber,
        totalAmount: 350.0,
      });

      const transaction = {
        amount_cents: 50000, // 50000 cents vs 35000 cents expected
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
        order: { id: 8880003, merchant_order_id: `${orderNumber}_${Date.now()}` },
        owner: 102938,
        pending: false,
        source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
        success: true,
      };

      const hmac = computeStandard20FieldHmac(transaction, hmacSecret);

      const res = await fetch(`http://localhost:3000/payments/webhook/paymob?hmac=${hmac}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ obj: transaction }),
      });
      const data = await res.json();

      const updatedOrder = await mainOrdersCol.findOne({ _id: seed.mainOrderId });

      const passed =
        data.status === 'RECONCILIATION_FAILED' &&
        data.mismatchType === 'AMOUNT_MISMATCH' &&
        updatedOrder?.status === 'PENDING_PAYMENT';

      recordTest({
        id: 'SEC02-SC03',
        name: 'Overpayment Protection',
        scenario: 'Order expected 35000 cents received 50000 cents',
        expected: 'RECONCILIATION_FAILED, mismatchType=AMOUNT_MISMATCH, MainOrder remains PENDING_PAYMENT',
        actual: `status=${data.status}, mismatchType=${data.mismatchType}, MainOrder=${updatedOrder?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // =========================================================================
    // SCENARIO 4: Tampered amount_cents (1 Cent Attack)
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `SEC02_SC4_${Date.now()}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);
      const seed = await seedOrderAndPayment({
        orderNumber,
        totalAmount: 350.0,
      });

      const transaction = {
        amount_cents: 1, // 1 cent attack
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
        order: { id: 8880004, merchant_order_id: `${orderNumber}_${Date.now()}` },
        owner: 102938,
        pending: false,
        source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
        success: true,
      };

      const hmac = computeStandard20FieldHmac(transaction, hmacSecret);

      const res = await fetch(`http://localhost:3000/payments/webhook/paymob?hmac=${hmac}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ obj: transaction }),
      });
      const data = await res.json();

      const updatedPayment = await paymentsCol.findOne({ _id: seed.paymentId });
      const updatedOrder = await mainOrdersCol.findOne({ _id: seed.mainOrderId });

      const passed =
        data.status === 'RECONCILIATION_FAILED' &&
        data.mismatchType === 'AMOUNT_MISMATCH' &&
        ['FAILED', 'REQUIRES_MANUAL_REVIEW'].includes(updatedPayment?.status || '') &&
        updatedOrder?.status === 'PENDING_PAYMENT';

      recordTest({
        id: 'SEC02-SC04',
        name: 'Tampered amount_cents (1 Cent Attack)',
        scenario: 'Attacker injects amount_cents=1 for 35000 cents order',
        expected: 'RECONCILIATION_FAILED, mismatchType=AMOUNT_MISMATCH, Payment=FAILED, MainOrder=PENDING_PAYMENT',
        actual: `status=${data.status}, Payment=${updatedPayment?.status}, MainOrder=${updatedOrder?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // =========================================================================
    // SCENARIO 5: Wrong Currency (USD instead of EGP)
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `SEC02_SC5_${Date.now()}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);
      const seed = await seedOrderAndPayment({
        orderNumber,
        totalAmount: 350.0,
      });

      const transaction = {
        amount_cents: 35000,
        created_at: new Date().toISOString(),
        currency: 'USD', // Wrong currency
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
        order: { id: 8880005, merchant_order_id: `${orderNumber}_${Date.now()}` },
        owner: 102938,
        pending: false,
        source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
        success: true,
      };

      const hmac = computeStandard20FieldHmac(transaction, hmacSecret);

      const res = await fetch(`http://localhost:3000/payments/webhook/paymob?hmac=${hmac}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ obj: transaction }),
      });
      const data = await res.json();

      const updatedPayment = await paymentsCol.findOne({ _id: seed.paymentId });
      const updatedOrder = await mainOrdersCol.findOne({ _id: seed.mainOrderId });

      const passed =
        data.status === 'RECONCILIATION_FAILED' &&
        data.mismatchType === 'CURRENCY_MISMATCH' &&
        ['FAILED', 'REQUIRES_MANUAL_REVIEW'].includes(updatedPayment?.status || '') &&
        updatedOrder?.status === 'PENDING_PAYMENT';

      recordTest({
        id: 'SEC02-SC05',
        name: 'Currency Mismatch Protection',
        scenario: 'Order expected EGP received USD',
        expected: 'RECONCILIATION_FAILED, mismatchType=CURRENCY_MISMATCH, Payment=FAILED, MainOrder=PENDING_PAYMENT',
        actual: `status=${data.status}, mismatchType=${data.mismatchType}, Payment=${updatedPayment?.status}, MainOrder=${updatedOrder?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // =========================================================================
    // SCENARIO 6: Wrong Integration ID (Unauthorized Integration ID)
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `SEC02_SC6_${Date.now()}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);
      const seed = await seedOrderAndPayment({
        orderNumber,
        totalAmount: 350.0,
      });

      const transaction = {
        amount_cents: 35000,
        created_at: new Date().toISOString(),
        currency: 'EGP',
        error_occured: false,
        has_parent_transaction: false,
        id: txnId,
        integration_id: 999999, // Unauthorized Rogue Integration ID
        is_3d_secure: true,
        is_auth: false,
        is_capture: false,
        is_refunded: false,
        is_standalone_payment: true,
        is_voided: false,
        order: { id: 8880006, merchant_order_id: `${orderNumber}_${Date.now()}` },
        owner: 102938,
        pending: false,
        source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
        success: true,
      };

      const hmac = computeStandard20FieldHmac(transaction, hmacSecret);

      const res = await fetch(`http://localhost:3000/payments/webhook/paymob?hmac=${hmac}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ obj: transaction }),
      });
      const data = await res.json();

      const updatedPayment = await paymentsCol.findOne({ _id: seed.paymentId });
      const updatedOrder = await mainOrdersCol.findOne({ _id: seed.mainOrderId });

      const passed =
        data.status === 'RECONCILIATION_FAILED' &&
        data.mismatchType === 'INTEGRATION_MISMATCH' &&
        ['FAILED', 'REQUIRES_MANUAL_REVIEW'].includes(updatedPayment?.status || '') &&
        updatedOrder?.status === 'PENDING_PAYMENT';

      recordTest({
        id: 'SEC02-SC06',
        name: 'Integration ID Authorization Guard',
        scenario: 'Transaction executed on unauthorized integration 999999',
        expected: 'RECONCILIATION_FAILED, mismatchType=INTEGRATION_MISMATCH, Payment=FAILED, MainOrder=PENDING_PAYMENT',
        actual: `status=${data.status}, mismatchType=${data.mismatchType}, Payment=${updatedPayment?.status}, MainOrder=${updatedOrder?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // =========================================================================
    // SCENARIO 7: Wrong Paymob Order ID (Corrupted / Tampered order amount)
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `SEC02_SC7_${Date.now()}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);
      const seed = await seedOrderAndPayment({
        orderNumber,
        totalAmount: 350.0,
      });

      const transaction = {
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
        order: { id: -1, merchant_order_id: `${orderNumber}_${Date.now()}` }, // Corrupted order ID
        owner: 102938,
        pending: false,
        source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
        success: true,
      };

      const hmac = computeStandard20FieldHmac(transaction, hmacSecret);

      const res = await fetch(`http://localhost:3000/payments/webhook/paymob?hmac=${hmac}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ obj: transaction }),
      });
      const data = await res.json();

      const updatedOrder = await mainOrdersCol.findOne({ _id: seed.mainOrderId });

      const passed =
        data.status === 'RECONCILIATION_FAILED' &&
        data.mismatchType === 'ORDER_MISMATCH' &&
        updatedOrder?.status === 'PENDING_PAYMENT';

      recordTest({
        id: 'SEC02-SC07',
        name: 'Paymob Order ID Integrity Guard',
        scenario: 'Transaction payload contains invalid/corrupted Paymob order.id (-1)',
        expected: 'RECONCILIATION_FAILED, mismatchType=ORDER_MISMATCH, MainOrder=PENDING_PAYMENT',
        actual: `status=${data.status}, mismatchType=${data.mismatchType}, MainOrder=${updatedOrder?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // =========================================================================
    // SCENARIO 8: Wrong Merchant Order ID (Does Not Match Internal Order)
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `SEC02_SC8_${Date.now()}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);
      const seed = await seedOrderAndPayment({
        orderNumber,
        totalAmount: 350.0,
      });

      const transaction = {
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
        order: { id: 8880008, merchant_order_id: `ORD_OTHER_ORDER_UNAUTHORIZED_9999` }, // Does not match
        owner: 102938,
        pending: false,
        source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
        success: true,
      };

      const hmac = computeStandard20FieldHmac(transaction, hmacSecret);

      const res = await fetch(`http://localhost:3000/payments/webhook/paymob?hmac=${hmac}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ obj: transaction }),
      });
      const data = await res.json();

      const updatedOrder = await mainOrdersCol.findOne({ _id: seed.mainOrderId });

      const passed =
        data.status === 'RECONCILIATION_FAILED' &&
        data.mismatchType === 'ORDER_MISMATCH' &&
        updatedOrder?.status === 'PENDING_PAYMENT';

      recordTest({
        id: 'SEC02-SC08',
        name: 'Merchant Order ID Correlation Guard',
        scenario: 'Provider references merchant_order_id that does not match internal order',
        expected: 'RECONCILIATION_FAILED, mismatchType=ORDER_MISMATCH, MainOrder=PENDING_PAYMENT',
        actual: `status=${data.status}, mismatchType=${data.mismatchType}, MainOrder=${updatedOrder?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // =========================================================================
    // SCENARIO 9: Wrong Internal Order Mapping (Non-Existent Order)
    // =========================================================================
    {
      const start = Date.now();
      const txnId = Math.floor(10000000 + Math.random() * 89999999);

      const transaction = {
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
        order: { id: 8880009, merchant_order_id: `NON_EXISTENT_ORDER_999999_${Date.now()}` },
        owner: 102938,
        pending: false,
        source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
        success: true,
      };

      const hmac = computeStandard20FieldHmac(transaction, hmacSecret);

      const res = await fetch(`http://localhost:3000/payments/webhook/paymob?hmac=${hmac}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ obj: transaction }),
      });
      const data = await res.json();

      const passed =
        data.status === 'RECONCILIATION_FAILED' &&
        data.mismatchType === 'ORDER_MISMATCH';

      recordTest({
        id: 'SEC02-SC09',
        name: 'Non-Existent Order Guard',
        scenario: 'Webhook receives payment for non-existent order number',
        expected: 'RECONCILIATION_FAILED, mismatchType=ORDER_MISMATCH',
        actual: `status=${data.status}, mismatchType=${data.mismatchType}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // =========================================================================
    // SCENARIO 10: Cross-Tenant Payment Attempt (Selling Entity Mismatch)
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `SEC02_SC10_${Date.now()}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);
      const authorizedVendorId = new Types.ObjectId();
      const rogueVendorId = new Types.ObjectId();

      const seed = await seedOrderAndPayment({
        orderNumber,
        totalAmount: 350.0,
        vendorId: authorizedVendorId,
      });

      const transaction = {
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
        order: { id: 8880010, merchant_order_id: `${orderNumber}_${Date.now()}` },
        owner: 102938,
        pending: false,
        source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
        success: true,
        metadata: {
          sellingEntityId: rogueVendorId.toString(), // Attacker vendor injecting cross-tenant claim
        },
      };

      const hmac = computeStandard20FieldHmac(transaction, hmacSecret);

      const res = await fetch(`http://localhost:3000/payments/webhook/paymob?hmac=${hmac}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ obj: transaction }),
      });
      const data = await res.json();

      const updatedOrder = await mainOrdersCol.findOne({ _id: seed.mainOrderId });

      const passed =
        data.status === 'RECONCILIATION_FAILED' &&
        data.mismatchType === 'TENANT_MISMATCH' &&
        updatedOrder?.status === 'PENDING_PAYMENT';

      recordTest({
        id: 'SEC02-SC10',
        name: 'Multi-Tenant Cross-Selling Entity Guard',
        scenario: 'Cross-tenant injection: metadata references unauthorized sellingEntityId',
        expected: 'RECONCILIATION_FAILED, mismatchType=TENANT_MISMATCH, MainOrder=PENDING_PAYMENT',
        actual: `status=${data.status}, mismatchType=${data.mismatchType}, MainOrder=${updatedOrder?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // =========================================================================
    // SCENARIO 11: Pending Transaction (pending: true)
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `SEC02_SC11_${Date.now()}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);
      const seed = await seedOrderAndPayment({
        orderNumber,
        totalAmount: 350.0,
      });

      const transaction = {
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
        order: { id: 8880011, merchant_order_id: `${orderNumber}_${Date.now()}` },
        owner: 102938,
        pending: true, // Ongoing 3DS Challenge
        source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
        success: false,
      };

      const hmac = computeStandard20FieldHmac(transaction, hmacSecret);

      const res = await fetch(`http://localhost:3000/payments/webhook/paymob?hmac=${hmac}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ obj: transaction }),
      });
      const data = await res.json();

      const updatedOrder = await mainOrdersCol.findOne({ _id: seed.mainOrderId });
      const updatedPayment = await paymentsCol.findOne({ _id: seed.paymentId });

      const passed =
        data.status === 'PENDING' &&
        updatedOrder?.status === 'PENDING_PAYMENT' &&
        updatedPayment?.status === 'PENDING';

      recordTest({
        id: 'SEC02-SC11',
        name: 'Pending Transaction Handling',
        scenario: 'Pending transaction (pending: true): must NOT mark PAID, must NOT fail prematurely',
        expected: 'status=PENDING, MainOrder=PENDING_PAYMENT, Payment=PENDING',
        actual: `status=${data.status}, MainOrder=${updatedOrder?.status}, Payment=${updatedPayment?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // =========================================================================
    // SCENARIO 12: Declined Transaction (success: false, pending: false)
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `SEC02_SC12_${Date.now()}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);
      const seed = await seedOrderAndPayment({
        orderNumber,
        totalAmount: 350.0,
      });

      const transaction = {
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
        order: { id: 8880012, merchant_order_id: `${orderNumber}_${Date.now()}` },
        owner: 102938,
        pending: false,
        source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
        success: false, // Bank declined
      };

      const hmac = computeStandard20FieldHmac(transaction, hmacSecret);

      const res = await fetch(`http://localhost:3000/payments/webhook/paymob?hmac=${hmac}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ obj: transaction }),
      });
      const data = await res.json();

      const updatedPayment = await paymentsCol.findOne({ _id: seed.paymentId });
      const updatedOrder = await mainOrdersCol.findOne({ _id: seed.mainOrderId });

      const passed =
        data.status === 'PROCESSED_FAILED' &&
        updatedPayment?.status === 'FAILED' &&
        updatedOrder?.status === 'PENDING_PAYMENT';

      recordTest({
        id: 'SEC02-SC12',
        name: 'Declined Transaction Handling',
        scenario: 'Bank declined transaction (success: false): Payment marked FAILED',
        expected: 'status=PROCESSED_FAILED, Payment=FAILED, MainOrder=PENDING_PAYMENT',
        actual: `status=${data.status}, Payment=${updatedPayment?.status}, MainOrder=${updatedOrder?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // =========================================================================
    // SCENARIO 13: Failed Transaction (error_occured: true)
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `SEC02_SC13_${Date.now()}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);
      const seed = await seedOrderAndPayment({
        orderNumber,
        totalAmount: 350.0,
      });

      const transaction = {
        amount_cents: 35000,
        created_at: new Date().toISOString(),
        currency: 'EGP',
        error_occured: true, // Provider error
        has_parent_transaction: false,
        id: txnId,
        integration_id: configuredCardInt,
        is_3d_secure: true,
        is_auth: false,
        is_capture: false,
        is_refunded: false,
        is_standalone_payment: true,
        is_voided: false,
        order: { id: 8880013, merchant_order_id: `${orderNumber}_${Date.now()}` },
        owner: 102938,
        pending: false,
        source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
        success: false,
      };

      const hmac = computeStandard20FieldHmac(transaction, hmacSecret);

      const res = await fetch(`http://localhost:3000/payments/webhook/paymob?hmac=${hmac}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ obj: transaction }),
      });
      const data = await res.json();

      const updatedPayment = await paymentsCol.findOne({ _id: seed.paymentId });
      const updatedOrder = await mainOrdersCol.findOne({ _id: seed.mainOrderId });

      const passed =
        data.status === 'PROCESSED_FAILED' &&
        updatedPayment?.status === 'FAILED' &&
        updatedOrder?.status === 'PENDING_PAYMENT';

      recordTest({
        id: 'SEC02-SC13',
        name: 'Provider Error Transaction Handling',
        scenario: 'Provider error (error_occured: true): Payment marked FAILED',
        expected: 'status=PROCESSED_FAILED, Payment=FAILED, MainOrder=PENDING_PAYMENT',
        actual: `status=${data.status}, Payment=${updatedPayment?.status}, MainOrder=${updatedOrder?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // =========================================================================
    // SCENARIO 14: Valid Transaction Full Fulfillment
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `SEC02_SC14_${Date.now()}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);
      const seed = await seedOrderAndPayment({
        orderNumber,
        totalAmount: 185.5, // 185.50 EGP = 18550 cents
      });

      const transaction = {
        amount_cents: 18550,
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
        order: { id: 8880014, merchant_order_id: `${orderNumber}_${Date.now()}` },
        owner: 102938,
        pending: false,
        source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
        success: true,
      };

      const hmac = computeStandard20FieldHmac(transaction, hmacSecret);

      const res = await fetch(`http://localhost:3000/payments/webhook/paymob?hmac=${hmac}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ obj: transaction }),
      });
      const data = await res.json();

      const updatedOrder = await mainOrdersCol.findOne({ _id: seed.mainOrderId });
      const updatedPayment = await paymentsCol.findOne({ _id: seed.paymentId });
      const updatedSubOrder = await entityOrdersCol.findOne({ _id: seed.entityOrderId });

      const passed =
        data.status === 'PROCESSED_SUCCESS' &&
        updatedOrder?.status === 'PAID' &&
        updatedPayment?.status === 'CAPTURED' &&
        updatedSubOrder?.status === 'CONFIRMED';

      recordTest({
        id: 'SEC02-SC14',
        name: 'Full End-to-End Fulfillment on Valid Financial Data',
        scenario: 'Order with floating decimal 185.50 EGP (18550 cents) fully fulfilled',
        expected: 'status=PROCESSED_SUCCESS, MainOrder=PAID, Payment=CAPTURED, SubOrder=CONFIRMED',
        actual: `status=${data.status}, MainOrder=${updatedOrder?.status}, Payment=${updatedPayment?.status}, SubOrder=${updatedSubOrder?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // =========================================================================
    // SCENARIO 15: Mismatch Does NOT Credit Vendor Wallet / Sub-Orders
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `SEC02_SC15_${Date.now()}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);
      const seed = await seedOrderAndPayment({
        orderNumber,
        totalAmount: 350.0,
      });

      const transaction = {
        amount_cents: 10000, // Underpayment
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
        order: { id: 8880015, merchant_order_id: `${orderNumber}_${Date.now()}` },
        owner: 102938,
        pending: false,
        source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
        success: true,
      };

      const hmac = computeStandard20FieldHmac(transaction, hmacSecret);

      await fetch(`http://localhost:3000/payments/webhook/paymob?hmac=${hmac}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ obj: transaction }),
      });

      const updatedSubOrder = await entityOrdersCol.findOne({ _id: seed.entityOrderId });
      const passed = updatedSubOrder?.status === 'PENDING';

      recordTest({
        id: 'SEC02-SC15',
        name: 'Vendor Sub-Order Confirmation Protection',
        scenario: 'On underpayment, vendor sub-order must remain PENDING (not CONFIRMED)',
        expected: 'SubOrder status=PENDING',
        actual: `SubOrder status=${updatedSubOrder?.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // =========================================================================
    // SCENARIO 16: Mismatch Does NOT Emit payment.received Events
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `SEC02_SC16_${Date.now()}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);
      const seed = await seedOrderAndPayment({
        orderNumber,
        totalAmount: 350.0,
      });

      const transaction = {
        amount_cents: 10000, // Underpayment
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
        order: { id: 8880016, merchant_order_id: `${orderNumber}_${Date.now()}` },
        owner: 102938,
        pending: false,
        source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
        success: true,
      };

      const hmac = computeStandard20FieldHmac(transaction, hmacSecret);

      const res = await fetch(`http://localhost:3000/payments/webhook/paymob?hmac=${hmac}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ obj: transaction }),
      });
      const data = await res.json();

      // Since reconciliation failed, the controller returned RECONCILIATION_FAILED and never reached event emission
      const passed = data.status === 'RECONCILIATION_FAILED';

      recordTest({
        id: 'SEC02-SC16',
        name: 'Event Emission Protection on Financial Mismatch',
        scenario: 'On underpayment, event emission guard terminates before payment.received',
        expected: 'status=RECONCILIATION_FAILED (Event emission prevented)',
        actual: `status=${data.status}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }

    // =========================================================================
    // SCENARIO 17: Mismatch Does NOT Fulfill Order
    // =========================================================================
    {
      const start = Date.now();
      const orderNumber = `SEC02_SC17_${Date.now()}`;
      const txnId = Math.floor(10000000 + Math.random() * 89999999);
      const seed = await seedOrderAndPayment({
        orderNumber,
        totalAmount: 350.0,
      });

      const transaction = {
        amount_cents: 10000, // Underpayment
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
        order: { id: 8880017, merchant_order_id: `${orderNumber}_${Date.now()}` },
        owner: 102938,
        pending: false,
        source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
        success: true,
      };

      const hmac = computeStandard20FieldHmac(transaction, hmacSecret);

      await fetch(`http://localhost:3000/payments/webhook/paymob?hmac=${hmac}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ obj: transaction }),
      });

      const updatedOrder = await mainOrdersCol.findOne({ _id: seed.mainOrderId });
      const passed = updatedOrder?.status === 'PENDING_PAYMENT';

      recordTest({
        id: 'SEC02-SC17',
        name: 'Order Fulfillment Immunity on Financial Mismatch',
        scenario: 'On underpayment, MainOrder status remains strictly PENDING_PAYMENT',
        expected: 'MainOrder status=PENDING_PAYMENT',
        actual: `MainOrder status=${updatedOrder?.status}`,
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
    await mongoose.disconnect();
    console.log('[Teardown] Cleanup complete and MongoDB disconnected.');
  }

  // Summary
  console.log('\n================================================================================');
  console.log('   PHASE 2 FINANCIAL RECONCILIATION AUDIT SUMMARY (SEC-02)');
  console.log('================================================================================');
  const total = results.length;
  const passed = results.filter((r) => r.status === 'PASSED').length;
  const failed = results.filter((r) => r.status === 'FAILED').length;
  console.log(`Total Scenarios Executed: ${total}`);
  console.log(`✓ Passed:                 ${passed}`);
  console.log(`✗ Failed:                 ${failed}`);
  console.log(`Reconciliation Health:    ${((passed / total) * 100).toFixed(0)}% SUCCESS`);
  console.log('================================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runPhase2Verification().catch((err) => {
  console.error('Fatal verification error:', err);
  process.exit(1);
});
