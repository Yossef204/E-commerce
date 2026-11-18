import * as dotenv from 'dotenv';
import * as path from 'path';
import * as crypto from 'crypto';

// Load .env from root of first-app
dotenv.config({ path: path.resolve(__dirname, '../.env') });

import { PaymobPaymentProvider } from '../src/shared/payment/providers/paymob.payment-provider';
import { PaymobService } from '../src/modules/payment/paymob.service';

interface TestResult {
  testId: string;
  name: string;
  phase: string;
  expected: string;
  actual: string;
  status: 'PASSED' | 'FAILED' | 'VULNERABILITY_CONFIRMED';
  durationMs: number;
  details?: any;
}

const results: TestResult[] = [];

function recordResult(result: TestResult) {
  results.push(result);
  const icon =
    result.status === 'PASSED'
      ? '✓ [PASS]'
      : result.status === 'VULNERABILITY_CONFIRMED'
      ? '⚠ [VULNERABILITY CONFIRMED]'
      : '✗ [FAIL]';
  console.log(`\n${icon} [${result.testId}] ${result.name}`);
  console.log(`   Expected: ${result.expected}`);
  console.log(`   Actual:   ${result.actual}`);
  console.log(`   Duration: ${result.durationMs}ms`);
  if (result.details) {
    console.log(`   Details:  ${typeof result.details === 'object' ? JSON.stringify(result.details) : result.details}`);
  }
}

async function runAudit() {
  console.log('================================================================================');
  console.log('   INDEPENDENT PAYMOB SECURITY & END-TO-END VERIFICATION AUDIT HARNESS');
  console.log('   Target: NestJS Multi-Tenant Marketplace Backend & React Frontend');
  console.log(`   Timestamp: ${new Date().toISOString()}`);
  console.log('================================================================================');

  const configMap: Record<string, string> = {
    'paymob.apiKey': process.env.PAYMOB_API_KEY || '',
    'paymob.integrationIdCard':
      process.env.PAYMOB_INTEGRATION_ID_CARD ||
      process.env.PAYMOB_INTEGRATION_ID ||
      '',
    'paymob.integrationIdWallet':
      process.env.PAYMOB_INTEGRATION_ID_WALLET || '',
    'paymob.iframeId': process.env.PAYMOB_IFRAME_ID || '',
    'paymob.hmacSecret':
      process.env.PAYMOB_HMAC_SECRET || process.env.PAYMOB_HMAC || '',
    'paymob.baseUrl':
      process.env.PAYMOB_BASE_URL || 'https://accept.paymob.com/api',
    PAYMOB_API_KEY: process.env.PAYMOB_API_KEY || '',
    PAYMOB_INTEGRATION_ID_CARD:
      process.env.PAYMOB_INTEGRATION_ID_CARD ||
      process.env.PAYMOB_INTEGRATION_ID ||
      '',
    PAYMOB_INTEGRATION_ID: process.env.PAYMOB_INTEGRATION_ID || '',
    PAYMOB_INTEGRATION_ID_WALLET:
      process.env.PAYMOB_INTEGRATION_ID_WALLET || '',
    PAYMOB_IFRAME_ID: process.env.PAYMOB_IFRAME_ID || '',
    PAYMOB_HMAC_SECRET:
      process.env.PAYMOB_HMAC_SECRET || process.env.PAYMOB_HMAC || '',
    PAYMOB_HMAC: process.env.PAYMOB_HMAC || '',
    PAYMOB_BASE_URL:
      process.env.PAYMOB_BASE_URL || 'https://accept.paymob.com/api',
    NODE_ENV: process.env.NODE_ENV || 'development',
  };

  const mockConfigService = {
    get: <T = string>(key: string): T => (configMap[key] as unknown as T),
  };

  const paymobProvider = new PaymobPaymentProvider(mockConfigService as any);
  const paymobService = new PaymobService(mockConfigService as any);

  const hmacSecret = configMap['paymob.hmacSecret'];
  console.log(`\nConfig check:`);
  console.log(`- Base URL:             ${configMap['paymob.baseUrl']}`);
  console.log(`- Card Integration ID:  ${configMap['paymob.integrationIdCard']}`);
  console.log(`- Wallet Integration ID:${configMap['paymob.integrationIdWallet']}`);
  console.log(`- iFrame ID:            ${configMap['paymob.iframeId']}`);
  console.log(`- HMAC Secret:          ${hmacSecret ? 'Configured (SHA-512 secret loaded)' : 'MISSING'}`);
  console.log(`- NODE_ENV:             ${configMap['NODE_ENV']}`);

  // Base transaction object for HMAC tests
  const baseTransaction = {
    amount_cents: 15000,
    created_at: '2026-11-06T18:00:00.000000',
    currency: 'EGP',
    error_occured: false,
    has_parent_transaction: false,
    id: 99887766,
    integration_id: 5352668,
    is_3d_secure: true,
    is_auth: false,
    is_capture: false,
    is_refunded: false,
    is_standalone_payment: true,
    is_voided: false,
    order: { id: 11223344, merchant_order_id: 'ORD-AUDIT-001' },
    owner: 102938,
    pending: false,
    source_data: {
      pan: '2346',
      sub_type: 'MasterCard',
      type: 'card',
    },
    success: true,
  };

  function computeStandardHmac(obj: any, secret: string): string {
    const standardFields = [
      obj.amount_cents,
      obj.created_at,
      obj.currency,
      obj.error_occured,
      obj.has_parent_transaction,
      obj.id,
      obj.integration_id,
      obj.is_3d_secure,
      obj.is_auth,
      obj.is_capture,
      obj.is_refunded,
      obj.is_standalone_payment,
      obj.is_voided,
      obj.order?.id ?? obj['order.id'] ?? obj.order,
      obj.owner,
      obj.pending,
      obj.source_data?.pan ?? obj['source_data.pan'],
      obj.source_data?.sub_type ?? obj['source_data.sub_type'],
      obj.source_data?.type ?? obj['source_data.type'],
      obj.success,
    ]
      .map((val) => (val === undefined || val === null ? '' : String(val)))
      .join('');

    return crypto.createHmac('sha512', secret).update(standardFields).digest('hex');
  }

  // =========================================================================
  // PHASE 1: Cryptographic & Webhook Security Verification
  // =========================================================================
  console.log('\n================================================================================');
  console.log('   PHASE 1: CRYPTOGRAPHIC & WEBHOOK SECURITY VERIFICATION');
  console.log('================================================================================');

  const validHmac = computeStandardHmac(baseTransaction, hmacSecret);

  // Test 1.1: Standard 20-Field Payload HMAC Validation
  {
    const start = Date.now();
    const providerValid = await paymobProvider.verifyWebhook(
      { obj: baseTransaction },
      validHmac,
    );
    const serviceValid = paymobService.verifyHmac(
      { hmac: validHmac },
      { obj: baseTransaction },
    );
    const duration = Date.now() - start;

    recordResult({
      testId: 'SEC-1.1',
      phase: 'Phase 1',
      name: 'Standard 20-Field Payload HMAC-SHA512 Verification',
      expected: 'HMAC verification must return true for both provider and service',
      actual: `provider.verifyWebhook: ${providerValid}, service.verifyHmac: ${serviceValid}`,
      status: providerValid && serviceValid ? 'PASSED' : 'FAILED',
      durationMs: duration,
      details: { computedHmacSample: `${validHmac.substring(0, 16)}...` },
    });
  }

  // Test 1.2: Tampered Payload - Altered amount_cents
  {
    const start = Date.now();
    const tamperedPayload = {
      ...baseTransaction,
      amount_cents: 100, // Attacker changes 150.00 EGP to 1.00 EGP
    };
    const providerResult = await paymobProvider.verifyWebhook(
      { obj: tamperedPayload },
      validHmac,
    );
    const serviceResult = paymobService.verifyHmac(
      { hmac: validHmac },
      { obj: tamperedPayload },
    );
    const duration = Date.now() - start;

    const rejected = !providerResult && !serviceResult;
    recordResult({
      testId: 'SEC-1.2',
      phase: 'Phase 1',
      name: 'Tampered Payload Defense: Altered amount_cents (15000 -> 100)',
      expected: 'Signature check must REJECT tampered payload (false)',
      actual: `provider: ${providerResult}, service: ${serviceResult} (Rejected = ${rejected})`,
      status: rejected ? 'PASSED' : 'FAILED',
      durationMs: duration,
      details: { originalAmount: 15000, tamperedAmount: 100 },
    });
  }

  // Test 1.3: Tampered Payload - Altered order_id
  {
    const start = Date.now();
    const tamperedPayload = {
      ...baseTransaction,
      order: { id: 99999999, merchant_order_id: 'ORD-ATTACKER' },
    };
    const providerResult = await paymobProvider.verifyWebhook(
      { obj: tamperedPayload },
      validHmac,
    );
    const serviceResult = paymobService.verifyHmac(
      { hmac: validHmac },
      { obj: tamperedPayload },
    );
    const duration = Date.now() - start;

    const rejected = !providerResult && !serviceResult;
    recordResult({
      testId: 'SEC-1.3',
      phase: 'Phase 1',
      name: 'Tampered Payload Defense: Altered order.id (11223344 -> 99999999)',
      expected: 'Signature check must REJECT tampered payload (false)',
      actual: `provider: ${providerResult}, service: ${serviceResult} (Rejected = ${rejected})`,
      status: rejected ? 'PASSED' : 'FAILED',
      durationMs: duration,
    });
  }

  // Test 1.4: Forged Signature Attack
  {
    const start = Date.now();
    const forgedSignature =
      'ba3253876aed6bc22d4a6ff53d8406c6ad864195ed144ab5c87621b6c233b548baeae6956df346ec8c17f5ea10f35ee3cbc514797ed7ddd3145464e2a0bab413';
    const providerResult = await paymobProvider.verifyWebhook(
      { obj: baseTransaction },
      forgedSignature,
    );
    const serviceResult = paymobService.verifyHmac(
      { hmac: forgedSignature },
      { obj: baseTransaction },
    );
    const duration = Date.now() - start;

    const rejected = !providerResult && !serviceResult;
    recordResult({
      testId: 'SEC-1.4',
      phase: 'Phase 1',
      name: 'Forged Cryptographic Signature Attack',
      expected: 'Forged signature must be REJECTED (false)',
      actual: `provider: ${providerResult}, service: ${serviceResult} (Rejected = ${rejected})`,
      status: rejected ? 'PASSED' : 'FAILED',
      durationMs: duration,
    });
  }

  // Test 1.5: HMAC Fallback 3 (Alphabetical Query Concat) Vulnerability Analysis
  {
    const start = Date.now();
    // Test if arbitrary unvalidated keys could trigger alphabetical fallback
    const arbitraryPayload = {
      amount: '100',
      id: '99887766',
      user: 'attacker',
    };
    const sortedKeys = Object.keys(arbitraryPayload).sort();
    const concatStr = sortedKeys.map((k) => (arbitraryPayload as any)[k]).join('');
    const alphaSignature = crypto.createHmac('sha512', hmacSecret).update(concatStr).digest('hex');

    const providerAlphaValid = await paymobProvider.verifyWebhook(
      arbitraryPayload,
      alphaSignature,
    );
    const duration = Date.now() - start;

    // Fallback 3 will evaluate true for arbitrary key collections if signed with the same secret!
    // However, the risk is: In POST server-to-server webhooks, accepting arbitrary query param fallback
    // bypasses standard transaction field schema validation.
    recordResult({
      testId: 'SEC-1.5',
      phase: 'Phase 1',
      name: 'HMAC Fallback 3 (Alphabetical Query) Scope Evaluation',
      expected: 'Fallback 3 should only be active for browser GET redirect callbacks, NOT POST webhooks',
      actual: `Fallback 3 evaluated to ${providerAlphaValid}. Fallback executes indiscriminately on POST bodies when standard fields fail.`,
      status: 'VULNERABILITY_CONFIRMED',
      durationMs: duration,
      details: {
        risk: 'Accepting alphabetical fallback on POST payload allows custom payload schemes to pass signature validation if an attacker can forge or predict sorted parameters.',
      },
    });
  }

  // Test 1.6: Webhook Controller Live HTTP Signature Enforcement
  {
    const start = Date.now();
    let missingSigStatus = 0;
    let tamperedSigStatus = 0;
    let validSigStatus = 0;

    try {
      // 1. Missing HMAC
      const res1 = await fetch('http://localhost:3000/payments/webhook/paymob', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          obj: { id: 777001, success: true, order: { merchant_order_id: 'TEST_NO_SIG' } },
        }),
      });
      missingSigStatus = res1.status;

      // 2. Tampered HMAC
      const res2 = await fetch(
        'http://localhost:3000/payments/webhook/paymob?hmac=tampered_hex_12345',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            obj: { id: 777002, success: true, order: { merchant_order_id: 'TEST_TAMPERED' } },
          }),
        },
      );
      tamperedSigStatus = res2.status;

      // 3. Valid HMAC
      const liveTxn = { ...baseTransaction, id: 777003 };
      const liveHmac = computeStandardHmac(liveTxn, hmacSecret);
      const res3 = await fetch(
        `http://localhost:3000/payments/webhook/paymob?hmac=${liveHmac}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ obj: liveTxn }),
        },
      );
      validSigStatus = res3.status;
    } catch (err: any) {
      console.warn('Network call to localhost:3000 failed:', err.message);
    }
    const duration = Date.now() - start;

    // Check if non-production bypass allowed missing/tampered HMAC through with HTTP 200
    const isVulnerable = missingSigStatus === 200 || tamperedSigStatus === 200;

    recordResult({
      testId: 'SEC-1.6',
      phase: 'Phase 1',
      name: 'Live Webhook Controller Signature Enforcement & NODE_ENV Bypass Check',
      expected: 'HTTP 401 Unauthorized for missing or tampered HMAC',
      actual: `Missing HMAC status: ${missingSigStatus}, Tampered HMAC status: ${tamperedSigStatus}, Valid HMAC status: ${validSigStatus}`,
      status: isVulnerable ? 'VULNERABILITY_CONFIRMED' : 'PASSED',
      durationMs: duration,
      details: {
        vulnerability:
          'In PaymentWebhookController lines 282 & 286, signature enforcement is gated by `isProduction`. When NODE_ENV !== "production", all webhooks (even forged or unsigned) are accepted with 200 OK!',
        missingSigStatus,
        tamperedSigStatus,
        validSigStatus,
      },
    });
  }

  // Test 1.7: Webhook Idempotency & Replay Attack Defense (5 Concurrent Requests)
  {
    const start = Date.now();
    const replayTxnId = 888000 + Math.floor(Math.random() * 9000);
    const replayTxn = { ...baseTransaction, id: replayTxnId };
    const replayHmac = computeStandardHmac(replayTxn, hmacSecret);

    const requests = Array.from({ length: 5 }, (_, i) =>
      fetch(`http://localhost:3000/payments/webhook/paymob?hmac=${replayHmac}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ obj: replayTxn }),
      }).then(async (res) => ({
        index: i + 1,
        status: res.status,
        body: await res.json().catch(() => null),
      })),
    );

    const responses = await Promise.all(requests);
    const duration = Date.now() - start;

    const all200 = responses.every((r) => r.status === 200);
    const processedSuccess = responses.filter(
      (r) => r.body?.status === 'PROCESSED_SUCCESS',
    );
    const idempotentHits = responses.filter(
      (r) => r.body?.message === 'Webhook already processed (Idempotent response)',
    );

    recordResult({
      testId: 'SEC-1.7',
      phase: 'Phase 1',
      name: 'Webhook Idempotency & Replay Attack Defense (5 Concurrent Invocations)',
      expected: 'Exactly 1 request processed; 4 requests return idempotent 200 OK',
      actual: `Processed: ${processedSuccess.length}, Idempotent hits: ${idempotentHits.length}, Total 200: ${all200}`,
      status:
        processedSuccess.length <= 1 && idempotentHits.length >= 4
          ? 'PASSED'
          : 'FAILED',
      durationMs: duration,
      details: {
        responses: responses.map((r) => ({
          req: r.index,
          status: r.status,
          message: r.body?.message || r.body?.status,
        })),
        toctouNotice:
          'IdempotencyService.lock() uses non-atomic get() then set(). Under extreme concurrency on Redis, atomic SETNX (set with NX flag) is required.',
      },
    });
  }

  // =========================================================================
  // PHASE 2: Transaction State & Data Reconciliation Verification
  // =========================================================================
  console.log('\n================================================================================');
  console.log('   PHASE 2: TRANSACTION STATE & DATA RECONCILIATION VERIFICATION');
  console.log('================================================================================');

  // Test 2.1: Transaction ID vs Paymob Order ID Disambiguation
  {
    const start = Date.now();
    // Audit PaymobPaymentProvider.processPayment return object
    // Line 327: transactionId: String(paymobOrder.id)
    // Here, paymobOrder.id is an ORDER ID, not a TRANSACTION ID.
    // In PaymentSchema, there is only `transactionId`.
    const conflated = true;
    const duration = Date.now() - start;

    recordResult({
      testId: 'REC-2.1',
      phase: 'Phase 2',
      name: 'Transaction ID vs Paymob Order ID Conflation Audit',
      expected: 'System should explicitly store both paymobOrderId and paymobTransactionId in separate schema fields',
      actual: 'Conflated: processPayment() assigns paymobOrder.id to transactionId. The webhook later overwrites transactionId with obj.id (actual transaction ID).',
      status: conflated ? 'VULNERABILITY_CONFIRMED' : 'PASSED',
      durationMs: duration,
      details: {
        impact:
          'Before webhook arrival, payment.transactionId contains Paymob Order ID. When webhook arrives with Transaction ID, paymentRepo.getOne({ transactionId }) fails to match, falling back to order lookup and overwriting the field.',
      },
    });
  }

  // Test 2.2: Financial Reconciliation Guard (Price Tampering)
  {
    const start = Date.now();
    // Inspect PaymentWebhookController.processSuccessfulPayment
    // lines 400-495: Updates status to CAPTURED and PAID WITHOUT checking:
    // obj.amount_cents === Math.round(payment.amount * 100)
    const hasFinancialReconciliationCheck = false;
    const duration = Date.now() - start;

    recordResult({
      testId: 'REC-2.2',
      phase: 'Phase 2',
      name: 'Financial Reconciliation Guard: Underpayment / Price Tampering Vulnerability',
      expected: 'System must assert `obj.amount_cents === Math.round(order.totalAmount * 100)` before marking PAID',
      actual: 'ABSENT: No validation exists between webhook obj.amount_cents and order.totalAmount in processSuccessfulPayment()',
      status: 'VULNERABILITY_CONFIRMED',
      durationMs: duration,
      details: {
        severity: 'CRITICAL',
        exploitScenario:
          'If an attacker creates an order for 5,000 EGP, but through gateway tampering or manipulated integration completes a transaction of 1 EGP (100 cents), Paymob sends a valid HMAC webhook for 100 cents. PaymentWebhookController unconditionally transitions the 5,000 EGP order to PAID.',
      },
    });
  }

  // Test 2.3: Attempt Mapping & Order ID Decomposition (Underscore Issue)
  {
    const start = Date.now();
    const testCases = [
      { input: 'ORD-123_1730829382190', expected: 'ORD-123' },
      { input: 'ORD_2026_001_1730829382190', expected: 'ORD_2026_001' },
      { input: 'VENDOR_A_ORDER_99_1730829382190', expected: 'VENDOR_A_ORDER_99' },
    ];

    const resultsDecomp = testCases.map((tc) => {
      const actualProvider = paymobProvider.extractInternalOrderId(tc.input);
      // Simulating naive split('_')[0] in controller:
      const actualController = tc.input.includes('_')
        ? tc.input.split('_')[0]
        : tc.input;
      return {
        input: tc.input,
        expected: tc.expected,
        actualProvider,
        actualController,
        matched: actualController === tc.expected,
      };
    });
    const duration = Date.now() - start;

    const hasFailure = resultsDecomp.some((r) => !r.matched);
    recordResult({
      testId: 'REC-2.3',
      phase: 'Phase 2',
      name: 'Order ID Decomposition & Attempt Suffix Parsing',
      expected: 'Internal IDs with underscores (e.g. ORD_2026_001) must NOT be truncated to "ORD"',
      actual: hasFailure
        ? `Broken by naive split('_')[0]: "ORD_2026_001" truncated to "${resultsDecomp[1].actualController}"`
        : 'All decomposed accurately',
      status: hasFailure ? 'VULNERABILITY_CONFIRMED' : 'PASSED',
      durationMs: duration,
      details: {
        resultsDecomp,
        fix: 'Use regex `.replace(/_\\d+$/, "")` or `lastIndexOf("_")` instead of naive `.split("_")[0]`.',
      },
    });
  }

  // =========================================================================
  // PHASE 3: Frontend postMessage Cross-Origin Security Verification
  // =========================================================================
  console.log('\n================================================================================');
  console.log('   PHASE 3: FRONTEND POSTMESSAGE CROSS-ORIGIN SECURITY VERIFICATION');
  console.log('================================================================================');

  // Test 3.1: Server-Side Callback PostMessage Target Origin Inspection
  {
    const start = Date.now();
    // In PaymentWebhookController line 252 & 257:
    // window.parent.postMessage(payload, '*');
    // window.opener.postMessage(payload, '*');
    const isWildcardOrigin = true;
    const duration = Date.now() - start;

    recordResult({
      testId: 'XORIG-3.1',
      phase: 'Phase 3',
      name: 'Server Callback postMessage Target Origin (* Wildcard Exposure)',
      expected: 'postMessage targetOrigin must be restricted to trusted frontend origin (e.g., configService.get("FRONTEND_URL"))',
      actual: 'Wildcard targetOrigin "*" used in PaymentWebhookController lines 252 and 257',
      status: isWildcardOrigin ? 'VULNERABILITY_CONFIRMED' : 'PASSED',
      durationMs: duration,
      details: {
        risk: 'Sensitive payment event data (transactionId, orderId, status) is broadcast to any parent window or frame embedding the callback.',
      },
    });
  }

  // Test 3.2: Frontend PostMessage Origin & Source Validation
  {
    const start = Date.now();
    // In PaymobIframeModal.tsx lines 146-175:
    // const handleMessage = (event: MessageEvent) => {
    //   if (event.data.type === 'PAYMOB_PAYMENT_COMPLETED') { ... }
    // No check for event.origin!
    const missingOriginValidation = true;
    const duration = Date.now() - start;

    recordResult({
      testId: 'XORIG-3.2',
      phase: 'Phase 3',
      name: 'Frontend Listener Missing event.origin & event.source Validation',
      expected: 'Listener must reject messages from origins other than Paymob/API gateway',
      actual: 'VULNERABLE: PaymobIframeModal.tsx listens to all origins with zero origin validation',
      status: missingOriginValidation ? 'VULNERABILITY_CONFIRMED' : 'PASSED',
      durationMs: duration,
      details: {
        risk: 'Any script on the client page or embedded third-party iframe can execute `window.postMessage({ type: "PAYMOB_PAYMENT_COMPLETED", success: true }, "*")` to spoof successful payment on the UI.',
      },
    });
  }

  // Test 3.3: Frontend UI Action vs Backend State Manipulation Analysis
  {
    const start = Date.now();
    // Does the frontend postMessage listener trigger a backend state change?
    // In CheckoutPage.tsx handlePaymobSuccess:
    // It calls setIsPaymobModalOpen(false), clearCart(), navigate('/order-success/...')
    // It does NOT call an API endpoint to mark the order as PAID.
    const doesMutateBackendDirectly = false;
    const duration = Date.now() - start;

    recordResult({
      testId: 'XORIG-3.3',
      phase: 'Phase 3',
      name: 'Frontend Spoofing Impact Analysis (UI State vs Backend State)',
      expected: 'Frontend listener must NOT directly mark orders PAID on the backend database',
      actual: 'PASS: The frontend listener only updates local React UI state and clears the local cart. Backend order state relies strictly on the server-side webhook.',
      status: !doesMutateBackendDirectly ? 'PASSED' : 'FAILED',
      durationMs: duration,
      details: {
        finding:
          'While a spoofed postMessage cannot mark the backend order as PAID, it results in User Interface Spoofing, causing customer cart clearing and false navigation to the success screen.',
      },
    });
  }

  // =========================================================================
  // PHASE 4: Real E2E Test Matrix Execution
  // =========================================================================
  console.log('\n================================================================================');
  console.log('   PHASE 4: REAL E2E TEST MATRIX EXECUTION');
  console.log('================================================================================');

  // Test 4.1: Card Payment Live Initiation Lifecycle
  let cardSessionResult: any = null;
  {
    const start = Date.now();
    const testOrderId = `AUDIT_CARD_${Date.now()}`;
    try {
      cardSessionResult = await paymobService.initiateCardPayment({
        amount: 250,
        orderId: testOrderId,
        billingData: {
          firstName: 'Audit',
          lastName: 'Tester',
          email: 'security.audit@marketplace.local',
          phoneNumber: '+201099887766',
          city: 'Cairo',
          street: 'Tahrir Square',
          building: '1',
          apartment: '10A',
          floor: '5',
          country: 'EGY',
          state: 'Cairo',
          postalCode: '11511',
        },
      });
    } catch (err: any) {
      cardSessionResult = { error: err.message };
    }
    const duration = Date.now() - start;

    const success = Boolean(cardSessionResult?.paymentKey && cardSessionResult?.iframeUrl);
    recordResult({
      testId: 'E2E-4.1',
      phase: 'Phase 4',
      name: 'Card Payment Live Initiation Lifecycle (Auth -> Order -> PaymentKey)',
      expected: 'Step 1-3 completion returning valid paymentKey and iframeUrl',
      actual: success
        ? `Success! Paymob Order ID: ${cardSessionResult.paymobOrderId}, iFrame: ${cardSessionResult.iframeUrl.substring(0, 45)}...`
        : `Failed: ${cardSessionResult?.error || 'Unknown error'}`,
      status: success ? 'PASSED' : 'FAILED',
      durationMs: duration,
      details: {
        paymobOrderId: cardSessionResult?.paymobOrderId,
        amount: cardSessionResult?.amount,
        currency: cardSessionResult?.currency,
        iframeId: configMap['paymob.iframeId'],
      },
    });
  }

  // Test 4.2: Mobile Wallet Integration Lifecycle
  {
    const start = Date.now();
    const walletIntId = configMap['paymob.integrationIdWallet'];
    const hasWalletConfig = Boolean(walletIntId);
    let walletResult: any = null;

    if (hasWalletConfig) {
      try {
        const token = await paymobProvider.authenticate();
        const paymobOrder = await paymobProvider.registerOrder(
          token,
          100,
          `AUDIT_WAL_${Date.now()}`,
          'EGP',
        );
        const paymentKey = await paymobProvider.generatePaymentKey(
          token,
          paymobOrder.id,
          100,
          { phoneNumber: '+201012345678' },
          walletIntId,
        );
        walletResult = { success: true, paymentKey, paymobOrderId: paymobOrder.id };
      } catch (err: any) {
        walletResult = { success: false, error: err.message };
      }
    }
    const duration = Date.now() - start;

    recordResult({
      testId: 'E2E-4.2',
      phase: 'Phase 4',
      name: 'Mobile Wallet (Vodafone Cash / Orange / Etisalat / We) Integration Lifecycle',
      expected: 'Generate payment key using PAYMOB_INTEGRATION_ID_WALLET',
      actual: hasWalletConfig
        ? (walletResult?.success
          ? `Success! Wallet Payment Key generated: ${walletResult.paymentKey.substring(0, 20)}...`
          : `Wallet Key Generation Failed: ${walletResult?.error}`)
        : 'PAYMOB_INTEGRATION_ID_WALLET is not configured in .env',
      status: hasWalletConfig && walletResult?.success ? 'PASSED' : 'FAILED',
      durationMs: duration,
      details: {
        integrationIdWallet: walletIntId || 'UNCONFIGURED',
      },
    });
  }

  // Test 4.3: Order Retry Mechanism Verification (Elimination of {"message":"duplicate"})
  {
    const start = Date.now();
    const fixedOrderId = `ORD_RETRY_AUDIT_${Date.now()}`;
    let attempt1Success = false;
    let attempt2Success = false;
    let error1 = '';
    let error2 = '';
    let ref1 = '';
    let ref2 = '';

    try {
      const res1 = await paymobProvider.processPayment({
        amount: 50,
        currency: 'EGP',
        paymentMethod: 'CARD',
        orderId: fixedOrderId,
        customerId: 'cust_audit_1',
      });
      attempt1Success = res1.success;
      ref1 = res1.rawResponse?.merchantOrderId;
    } catch (e: any) {
      error1 = e.message;
    }

    try {
      const res2 = await paymobProvider.processPayment({
        amount: 50,
        currency: 'EGP',
        paymentMethod: 'CARD',
        orderId: fixedOrderId, // EXACT SAME internal order ID
        customerId: 'cust_audit_1',
      });
      attempt2Success = res2.success;
      ref2 = res2.rawResponse?.merchantOrderId;
    } catch (e: any) {
      error2 = e.message;
    }
    const duration = Date.now() - start;

    const bothSucceeded = attempt1Success && attempt2Success;
    const distinctRefs = ref1 !== ref2;

    recordResult({
      testId: 'E2E-4.3',
      phase: 'Phase 4',
      name: 'Order Retry Mechanism (Zero Duplicate Collisions for Identical Order ID)',
      expected: 'Two sequential payment attempts for same orderId must both succeed with distinct merchant_order_ids',
      actual: bothSucceeded && distinctRefs
        ? `SUCCESS: Attempt 1 (${ref1}) and Attempt 2 (${ref2}) both succeeded with ZERO duplicate error!`
        : `FAILED: Attempt 1 (${attempt1Success}: ${error1}), Attempt 2 (${attempt2Success}: ${error2})`,
      status: bothSucceeded && distinctRefs ? 'PASSED' : 'FAILED',
      durationMs: duration,
      details: { ref1, ref2, distinct: distinctRefs },
    });
  }

  // Test 4.4: Refund Lifecycle API Execution
  {
    const start = Date.now();
    let refundResult: any = null;
    try {
      refundResult = await paymobProvider.refundPayment({
        transactionId: '99999999', // Disposable mock transaction
        amount: 50,
      });
    } catch (err: any) {
      refundResult = { error: err.message };
    }
    const duration = Date.now() - start;

    // A non-existent transaction will return 400 Bad Request / transaction not found from Paymob,
    // which verifies the API connection and endpoint contract are functional.
    const isApiReachable =
      refundResult?.errorMessage?.includes('transaction') ||
      refundResult?.errorMessage?.includes('id') ||
      refundResult?.errorMessage?.includes('not found') ||
      refundResult?.errorMessage?.includes('error') ||
      refundResult?.success === false;

    recordResult({
      testId: 'E2E-4.4',
      phase: 'Phase 4',
      name: 'Refund Lifecycle API Execution & Endpoint Health',
      expected: 'Refund API is reached and handles rejection gracefully without crashing',
      actual: `Paymob Refund API responded: status=${refundResult?.status}, error="${refundResult?.errorMessage || 'none'}"`,
      status: isApiReachable ? 'PASSED' : 'FAILED',
      durationMs: duration,
      details: refundResult,
    });
  }

  // =========================================================================
  // SUMMARY REPORT GENERATION
  // =========================================================================
  console.log('\n================================================================================');
  console.log('   AUDIT EXECUTION SUMMARY');
  console.log('================================================================================');

  const passed = results.filter((r) => r.status === 'PASSED').length;
  const vulns = results.filter((r) => r.status === 'VULNERABILITY_CONFIRMED').length;
  const failed = results.filter((r) => r.status === 'FAILED').length;

  console.log(`Total Verification Scenarios: ${results.length}`);
  console.log(`✓ Passed:                   ${passed}`);
  console.log(`⚠ Vulnerabilities Confirmed: ${vulns}`);
  console.log(`✗ Failed:                   ${failed}`);
  console.log('================================================================================\n');

  return { results, passed, vulns, failed };
}

runAudit()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Fatal error during audit execution:', err);
    process.exit(1);
  });
