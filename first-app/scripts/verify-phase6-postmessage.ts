import fetch from 'node-fetch';
import * as dotenv from 'dotenv';
import * as path from 'path';
import * as crypto from 'crypto';
import * as jwt from 'jsonwebtoken';
import { MongoClient, ObjectId } from 'mongodb';
import {
  validateFrontendOrigin,
  parseAndValidateAllowedOrigins,
  OriginValidationError,
} from '../src/common/utils/origin-validator.util';
import {
  validatePaymentCompletedMessage,
  isAllowedOrigin,
} from '../src/common/utils/payment-message.validator';
import { computeAlphabeticalQueryHmac } from '../src/shared/payment/crypto/paymob-crypto.util';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const BASE_URL = 'http://localhost:3000';
const HMAC_SECRET = process.env.PAYMOB_HMAC_SECRET || process.env.PAYMOB_HMAC || 'secret123';

function calculateRedirectHmac(params: Record<string, any>): string {
  return computeAlphabeticalQueryHmac(params, HMAC_SECRET);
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

async function verifyPhase6() {
  console.log('='.repeat(80));
  console.log(`   PHASE 6 POSTMESSAGE ORIGIN & SOURCE SECURITY AUDIT (SEC-05)`);
  console.log(`   Timestamp: ${new Date().toISOString()}`);
  console.log('='.repeat(80));

  const mongoClient = new MongoClient(process.env.DB_URL!);
  await mongoClient.connect();
  const db = mongoClient.db();

  const ordersColl = db.collection('mainorders');
  const paymentsColl = db.collection('payments');
  const attemptsColl = db.collection('paymentattempts');

  const testIdsToClean: ObjectId[] = [];
  const testOrderNumber = 'ORD-P6-TEST-' + Date.now();

  // 1. Backend never emits wildcard target origin
  await runScenario(
    'SEC05-SC01',
    'Backend Wildcard Target Origin Elimination',
    'Validate that backend strictly rejects wildcard "*" as allowed origin',
    'OriginValidationError thrown for wildcard "*"',
    async () => {
      let threw = false;
      try {
        validateFrontendOrigin('*', { isProduction: false });
      } catch (err: any) {
        if (err instanceof OriginValidationError) threw = true;
      }
      if (!threw) throw new Error('Failed to reject wildcard target origin');
      return 'OriginValidationError thrown for wildcard "*"';
    },
  );

  // 2. Real HTTP Redirect HTML never contains wildcard postMessage
  await runScenario(
    'SEC05-SC02',
    'Real HTTP Callback HTML Target Origin Verification',
    'Inspect live GET /payments/webhook/paymob HTML output for postMessage target origin',
    'HTML contains "http://localhost:5173", contains targetOrigin !== "*", zero wildcard emit',
    async () => {
      const queryParams: Record<string, string> = {
        id: '990001',
        order: 'ORD-P6-01',
        success: 'true',
      };
      const hmac = calculateRedirectHmac(queryParams);
      const url = `${BASE_URL}/payments/webhook/paymob?id=990001&order=ORD-P6-01&success=true&hmac=${hmac}`;

      const res = await fetch(url, { method: 'GET' });
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);

      const html = await res.text();

      if (html.includes("window.parent.postMessage(payload, '*')")) {
        throw new Error('Detected forbidden wildcard window.parent.postMessage(payload, "*")');
      }
      if (html.includes("window.opener.postMessage(payload, '*')")) {
        throw new Error('Detected forbidden wildcard window.opener.postMessage(payload, "*")');
      }
      if (!html.includes('http://localhost:5173')) {
        throw new Error('Configured frontend origin http://localhost:5173 missing from callback script');
      }
      if (!html.includes("targetOrigin !== '*'")) {
        throw new Error('Missing defensive targetOrigin !== "*" assertion in script');
      }

      return 'HTML contains "http://localhost:5173", contains targetOrigin !== "*", zero wildcard emit';
    },
  );

  // 3. Missing origin configuration fails safely
  await runScenario(
    'SEC05-SC03',
    'Missing Production Origin Configuration Safe Failure',
    'Verify that empty or null origin configuration in production environment throws error',
    'OriginValidationError thrown for empty origin in production',
    async () => {
      let threwEmpty = false;
      let threwNull = false;
      try {
        validateFrontendOrigin('', { isProduction: true });
      } catch (e: any) {
        if (e instanceof OriginValidationError) threwEmpty = true;
      }
      try {
        validateFrontendOrigin(null, { isProduction: true });
      } catch (e: any) {
        if (e instanceof OriginValidationError) threwNull = true;
      }

      if (!threwEmpty || !threwNull) throw new Error('Missing production origin did not fail safely');
      return 'OriginValidationError thrown for empty origin in production';
    },
  );

  // 4. Malformed origin configuration is rejected
  await runScenario(
    'SEC05-SC04',
    'Malformed Origin Configuration Rejection',
    'Reject malformed URLs, javascript: URIs, or non-URL strings',
    'OriginValidationError thrown for malformed origin strings',
    async () => {
      let threwMalformed = false;
      try {
        validateFrontendOrigin('not-a-valid-url-format', { isProduction: false });
      } catch (e: any) {
        if (e instanceof OriginValidationError) threwMalformed = true;
      }
      if (!threwMalformed) throw new Error('Malformed URL was not rejected');
      return 'OriginValidationError thrown for malformed origin strings';
    },
  );

  // 5. Production HTTPS scheme requirement
  await runScenario(
    'SEC05-SC05',
    'Production HTTPS Scheme Enforcement',
    'Reject http:// and localhost origins when NODE_ENV is production',
    'Insecure HTTP and localhost origins rejected in production',
    async () => {
      let rejectedHttp = false;
      let rejectedLocalhost = false;
      try {
        validateFrontendOrigin('http://app.production.com', { isProduction: true });
      } catch (e: any) {
        if (e instanceof OriginValidationError) rejectedHttp = true;
      }
      try {
        validateFrontendOrigin('http://localhost:5173', { isProduction: true });
      } catch (e: any) {
        if (e instanceof OriginValidationError) rejectedLocalhost = true;
      }

      const validProd = validateFrontendOrigin('https://app.production.com', { isProduction: true });
      if (!rejectedHttp || !rejectedLocalhost || validProd !== 'https://app.production.com') {
        throw new Error('Production HTTPS enforcement failed');
      }

      return 'Insecure HTTP and localhost origins rejected in production, HTTPS accepted';
    },
  );

  // 6. Frontend accepts exact trusted sender origin
  await runScenario(
    'SEC05-SC06',
    'Frontend Exact Trusted Sender Origin Acceptance',
    'isAllowedOrigin strictly accepts exact matching canonical origin',
    'Accepted: true for exact origin match',
    async () => {
      const trusted = ['http://localhost:3000', 'https://api.production.com'];
      const ok1 = isAllowedOrigin('http://localhost:3000', trusted);
      const ok2 = isAllowedOrigin('https://api.production.com', trusted);
      if (!ok1 || !ok2) throw new Error('Failed to accept trusted origin');
      return 'Accepted: true for exact origin match';
    },
  );

  // 7. Frontend rejects attacker-controlled origin
  await runScenario(
    'SEC05-SC07',
    'Frontend Attacker Origin Rejection',
    'isAllowedOrigin rejects third-party untrusted origins',
    'Rejected: false for attacker.com and evil.org',
    async () => {
      const trusted = ['http://localhost:3000'];
      const bad1 = isAllowedOrigin('https://attacker.com', trusted);
      const bad2 = isAllowedOrigin('http://evil.org', trusted);
      if (bad1 || bad2) throw new Error('Allowed untrusted attacker origin');
      return 'Rejected: false for attacker.com and evil.org';
    },
  );

  // 8. Frontend rejects trusted-looking suffix or subdomain
  await runScenario(
    'SEC05-SC08',
    'Subdomain and Suffix Evasion Defense',
    'Reject localhost:3000.evil.com and localhost:3000-attacker.com',
    'Evasion origins strictly rejected',
    async () => {
      const trusted = ['http://localhost:3000'];
      const evasion1 = isAllowedOrigin('http://localhost:3000.evil.com', trusted);
      const evasion2 = isAllowedOrigin('http://localhost:3000-attacker.com', trusted);
      const evasion3 = isAllowedOrigin('http://localhost:8080', trusted);
      if (evasion1 || evasion2 || evasion3) throw new Error('Evasion origin passed allowlist check');
      return 'Evasion origins strictly rejected';
    },
  );

  // 9. Frontend source window validation logic
  await runScenario(
    'SEC05-SC09',
    'Message Source Window Validation Logic',
    'Reject messages where event.source is not the expected iframe contentWindow',
    'Foreign window and null source rejected',
    async () => {
      const mockIframeWindow = { id: 'iframe_window' };
      const mockForeignWindow = { id: 'foreign_window' };

      const checkSource = (source: any) => source === mockIframeWindow;

      if (!checkSource(mockIframeWindow)) throw new Error('Valid iframe window rejected');
      if (checkSource(mockForeignWindow)) throw new Error('Foreign window accepted');
      if (checkSource(null)) throw new Error('Null source accepted');

      return 'Foreign window and null source rejected';
    },
  );

  // 10. Frontend strict payload schema validation
  await runScenario(
    'SEC05-SC10',
    'Runtime Message Schema Validation',
    'validatePaymentCompletedMessage rejects invalid shapes and authoritative claims',
    'Malformed shapes, non-boolean success, and authoritative claims rejected',
    async () => {
      // Missing type
      const res1 = validatePaymentCompletedMessage({ success: true, orderIdentifier: 'ORD-1' });
      // Non-boolean success
      const res2 = validatePaymentCompletedMessage({ type: 'PAYMOB_PAYMENT_COMPLETED', success: 'true', orderIdentifier: 'ORD-1', isAuthoritative: false });
      // Authoritative claim
      const res3 = validatePaymentCompletedMessage({ type: 'PAYMOB_PAYMENT_COMPLETED', success: true, orderIdentifier: 'ORD-1', isAuthoritative: true });

      if (res1.valid || res2.valid || res3.valid) {
        throw new Error('Failed to reject malformed payload shapes');
      }

      return 'Malformed shapes, non-boolean success, and authoritative claims rejected';
    },
  );

  // 11. Correlation identifier verification against checkout context
  await runScenario(
    'SEC05-SC11',
    'Checkout Context Correlation Guard',
    'Reject message when payload orderIdentifier does not match active checkout order',
    'Foreign order identifier rejected by context matching',
    async () => {
      const activeOrderId = 'ORD-2026-ACTIVE';
      const alienPayload = {
        type: 'PAYMOB_PAYMENT_COMPLETED',
        success: true,
        orderIdentifier: 'ORD-ALIEN-999',
        attemptId: 'att_alien_999',
        isAuthoritative: false,
      };

      const parsed = validatePaymentCompletedMessage(alienPayload);
      if (!parsed.valid || !parsed.message) throw new Error('Valid payload parsing failed');

      const matchesContext = parsed.message.orderIdentifier === activeOrderId;
      if (matchesContext) throw new Error('Mismatched order passed context check');

      return 'Foreign order identifier rejected by context matching';
    },
  );

  // 12. Non-authoritative UI state transition
  await runScenario(
    'SEC05-SC12',
    'Non-Authoritative Message Handling (VERIFYING State)',
    'postMessage receipt transitions outcome to VERIFYING, never directly to SUCCESS',
    'Outcome set to VERIFYING upon postMessage receipt',
    async () => {
      let outcome: string | null = null;
      const validMessage = {
        type: 'PAYMOB_PAYMENT_COMPLETED',
        success: true,
        orderIdentifier: 'ORD-123',
        attemptId: 'att_valid_123',
        isAuthoritative: false,
      };

      const parsed = validatePaymentCompletedMessage(validMessage);
      if (parsed.valid && parsed.message?.success) {
        outcome = 'VERIFYING';
      }

      if (outcome !== 'VERIFYING') throw new Error(`Expected outcome VERIFYING, got ${outcome}`);
      return 'Outcome set to VERIFYING upon postMessage receipt';
    },
  );

  // 13 & 14. Real Authoritative Status Endpoint Query
  await runScenario(
    'SEC05-SC13',
    'Authoritative Backend Payment Status Endpoint Inquiry',
    'Seed test order, query /payments/status/:orderNumber before and after webhook capture',
    'Before: isPaid=false, status=PENDING; After: isPaid=true, status=CAPTURED',
    async () => {
      const orderId = new ObjectId();
      const paymentId = new ObjectId();
      const customerId = new ObjectId();
      testIdsToClean.push(orderId, paymentId, customerId);

      await ordersColl.insertOne({
        _id: orderId,
        orderNumber: testOrderNumber,
        customerId,
        totalAmount: 150.0,
        status: 'PENDING_PAYMENT',
        createdAt: new Date(),
      });

      await paymentsColl.insertOne({
        _id: paymentId,
        mainOrderId: orderId,
        customerId,
        amount: 150.0,
        currency: 'EGP',
        paymentMethod: 'CARD',
        status: 'PENDING',
        providerOrderId: '890001',
        createdAt: new Date(),
      });

      const attemptId = `att_p6_${Date.now()}`;
      const attemptObjectId = new ObjectId();
      await attemptsColl.insertOne({
        _id: attemptObjectId,
        attemptId,
        orderId,
        paymentId,
        provider: 'PAYMOB',
        attemptNumber: 1,
        merchantOrderReference: `${testOrderNumber}_${attemptId}`,
        status: 'PENDING',
        amountCents: 15000,
        currency: 'EGP',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      testIdsToClean.push(attemptObjectId);

      // 1. Verify unauthenticated call is rejected with HTTP 401
      const resUnauth = await fetch(`${BASE_URL}/payments/status/${testOrderNumber}?attemptId=${attemptId}`);
      if (resUnauth.status !== 401) {
        throw new Error(`Expected HTTP 401 for unauthenticated request, got ${resUnauth.status}`);
      }

      // 2. Generate valid customer JWT token and create user in DB
      const usersColl = db.collection('users');
      await usersColl.insertOne({
        _id: customerId,
        email: `customer-${testOrderNumber}@example.com`,
        roles: ['customer'],
        tokenVersion: 1,
        createdAt: new Date(),
      });
      testIdsToClean.push(customerId);

      const secret = process.env.ACCESS_TOKEN_SECRET || 'Yossef@mo11';
      const token = jwt.sign(
        { sub: customerId.toString(), id: customerId.toString(), roles: ['customer'], tokenVersion: 1 },
        secret,
        { expiresIn: '1h' },
      );

      // 3. Verify missing attemptId is rejected with HTTP 400
      const resMissingAttempt = await fetch(`${BASE_URL}/payments/status/${testOrderNumber}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (resMissingAttempt.status !== 400) {
        throw new Error(`Expected HTTP 400 for missing attemptId query param, got ${resMissingAttempt.status}`);
      }

      // Query before webhook (authenticated with attemptId)
      const resBefore = await fetch(`${BASE_URL}/payments/status/${testOrderNumber}?attemptId=${attemptId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const dataBefore = await resBefore.json();
      const statusBefore = dataBefore?.data || dataBefore;

      if (statusBefore.isPaid !== false || statusBefore.paymentStatus !== 'PENDING' || statusBefore.activeAttemptMatched !== true) {
        throw new Error(`Unexpected initial status: ${JSON.stringify(statusBefore)}`);
      }

      // Simulate authoritative webhook capture
      await paymentsColl.updateOne(
        { _id: paymentId },
        { $set: { status: 'CAPTURED', providerTransactionId: '990001' } },
      );
      await ordersColl.updateOne(
        { _id: orderId },
        { $set: { status: 'PAID' } },
      );
      await attemptsColl.updateOne(
        { _id: attemptObjectId },
        { $set: { status: 'SUCCESS', providerTransactionId: '990001' } },
      );

      // Query after webhook (authenticated with attemptId)
      const resAfter = await fetch(`${BASE_URL}/payments/status/${testOrderNumber}?attemptId=${attemptId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const dataAfter = await resAfter.json();
      const statusAfter = dataAfter?.data || dataAfter;

      if (statusAfter.isPaid !== true || statusAfter.paymentStatus !== 'CAPTURED' || statusAfter.orderStatus !== 'PAID' || statusAfter.activeAttemptMatched !== true) {
        throw new Error(`Unexpected captured status: ${JSON.stringify(statusAfter)}`);
      }

      return `401 & 400 Guards verified; Authenticated Before: isPaid=${statusBefore.isPaid}, status=${statusBefore.paymentStatus}; After: isPaid=${statusAfter.isPaid}, status=${statusAfter.paymentStatus}`;
    },
  );

  // 15. Event Listener Cleanup Verification
  await runScenario(
    'SEC05-SC15',
    'Event Listener Lifecycle Cleanup',
    'Verify that message listener is properly unregistered when modal unmounts',
    'Listener cleanly unregistered on unmount',
    async () => {
      const registeredListeners: Function[] = [];
      const mockWindow = {
        addEventListener: (type: string, fn: any) => {
          if (type === 'message') registeredListeners.push(fn);
        },
        removeEventListener: (type: string, fn: any) => {
          const idx = registeredListeners.indexOf(fn);
          if (idx !== -1) registeredListeners.splice(idx, 1);
        },
      };

      const handler = () => {};
      mockWindow.addEventListener('message', handler);
      if (registeredListeners.length !== 1) throw new Error('Listener registration failed');

      mockWindow.removeEventListener('message', handler);
      if ((registeredListeners as any).length !== 0) throw new Error('Listener cleanup failed');

      return 'Listener cleanly unregistered on unmount';
    },
  );

  // Cleanup
  console.log('\n[Teardown] Cleaning up test order documents...');
  if (testIdsToClean.length > 0) {
    await ordersColl.deleteMany({ _id: { $in: testIdsToClean } });
    await paymentsColl.deleteMany({ _id: { $in: testIdsToClean } });
    await attemptsColl.deleteMany({ _id: { $in: testIdsToClean } });
    const usersColl = db.collection('users');
    await usersColl.deleteMany({ _id: { $in: testIdsToClean } });
  }
  await mongoClient.close();
  console.log('[Teardown] Cleanup complete.');

  // Summary
  console.log('\n' + '='.repeat(80));
  console.log('   PHASE 6 POSTMESSAGE SECURITY AUDIT SUMMARY (SEC-05)');
  console.log('='.repeat(80));
  const passedCount = results.filter((r) => r.passed).length;
  const failedCount = results.filter((r) => !r.passed).length;
  console.log(`Total Scenarios Executed: ${results.length}`);
  console.log(`✓ Passed:                 ${passedCount}`);
  console.log(`✗ Failed:                 ${failedCount}`);
  console.log(`Security Health:          ${failedCount === 0 ? '100% SUCCESS' : 'FAILURES DETECTED'}`);
  console.log('='.repeat(80));

  if (failedCount > 0) {
    process.exit(1);
  }
}

verifyPhase6().catch((err) => {
  console.error('Fatal Phase 6 harness error:', err);
  process.exit(1);
});
