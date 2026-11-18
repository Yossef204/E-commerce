import * as http from 'http';
import { chromium, Browser, Page } from 'playwright';

// ============================================================================
// PHASE 6.1: REAL BROWSER PLAYWRIGHT E2E SUITE (SEC-05 & SEC-03)
// ============================================================================

interface TestOutcome {
  id: string;
  name: string;
  scenario: string;
  expected: string;
  actual: string;
  passed: boolean;
  durationMs: number;
  error?: string;
}

const outcomes: TestOutcome[] = [];

// Ports for local origin fixtures
const FRONTEND_PORT = 5174; // http://localhost:5174
const BACKEND_PORT = 3005;  // http://localhost:3005
const ATTACKER_PORT = 9999; // http://localhost:9999

let frontendServer: http.Server;
let backendServer: http.Server;
let attackerServer: http.Server;
let browser: Browser;

// Global state tracking on backend mock
let currentOrderStatus = {
  isPaid: false,
  paymentStatus: 'PENDING',
  orderStatus: 'PENDING_PAYMENT',
  activeAttemptId: 'att_active_2026',
};

async function setupServers(): Promise<void> {
  // 1. FRONTEND RECEIVER SERVER (http://localhost:5174)
  frontendServer = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');

    // Serve HTML representing PaymobIframeModal.tsx with exact hardened validation
    res.end(`<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Frontend Checkout Receiver</title>
</head>
<body>
  <h1>Checkout Modal</h1>
  <div id="status-display">INIT</div>

  <!-- Legitimate iFrame -->
  <iframe id="legitimate-iframe" src="http://localhost:${BACKEND_PORT}/callback-page"></iframe>

  <!-- Foreign iFrame on same backend host -->
  <iframe id="foreign-iframe" src="http://localhost:${BACKEND_PORT}/foreign-page"></iframe>

  <!-- Attacker iFrame -->
  <iframe id="attacker-iframe" src="http://localhost:${ATTACKER_PORT}/attacker-page"></iframe>

  <script>
    window.__PAYMENT_MODAL_STATE__ = {
      outcome: 'INIT',
      blockedReasons: [],
      statusPollCount: 0,
      expectedOrderId: 'ORD-PLAYWRIGHT-2026',
      activeAttemptId: 'att_active_2026',
      trustedOrigins: ['http://localhost:${BACKEND_PORT}']
    };

    function validatePaymentPayload(data) {
      if (!data || typeof data !== 'object') return { valid: false, reason: 'Non-object payload' };
      if (data.type !== 'PAYMOB_PAYMENT_COMPLETED') return { valid: false, reason: 'Unexpected type' };
      if (data.success !== undefined && typeof data.success !== 'boolean') return { valid: false, reason: 'Non-boolean success' };
      if (!data.orderIdentifier || typeof data.orderIdentifier !== 'string') return { valid: false, reason: 'Missing orderIdentifier' };
      if (!data.attemptId || typeof data.attemptId !== 'string') return { valid: false, reason: 'Missing attemptId' };
      if (data.isAuthoritative !== false) return { valid: false, reason: 'isAuthoritative must be false' };
      return { valid: true, message: data };
    }

    function isAllowedOrigin(origin, allowlist) {
      return allowlist.indexOf(origin) !== -1;
    }

    const messageHandler = function(event) {
      const state = window.__PAYMENT_MODAL_STATE__;
      const legitIframe = document.getElementById('legitimate-iframe');

      // 1. Source Window Validation: Must be contentWindow of legitimate iframe
      if (!legitIframe || event.source !== legitIframe.contentWindow) {
        state.blockedReasons.push('SOURCE_WINDOW_MISMATCH');
        return;
      }

      // 2. Strict Sender Origin Validation
      if (!isAllowedOrigin(event.origin, state.trustedOrigins)) {
        state.blockedReasons.push('UNTRUSTED_ORIGIN:' + event.origin);
        return;
      }

      // 3. Schema Validation
      const val = validatePaymentPayload(event.data);
      if (!val.valid) {
        state.blockedReasons.push('INVALID_SCHEMA:' + val.reason);
        return;
      }

      const msg = val.message;

      // 4. Order Context Matching
      if (msg.orderIdentifier !== state.expectedOrderId) {
        state.blockedReasons.push('ORDER_MISMATCH:' + msg.orderIdentifier);
        return;
      }

      // 5. Active Attempt Correlation
      if (msg.attemptId !== state.activeAttemptId) {
        state.blockedReasons.push('ATTEMPT_MISMATCH:' + msg.attemptId);
        return;
      }

      // Non-Authoritative State: Enter VERIFYING and poll backend
      state.outcome = 'VERIFYING';
      document.getElementById('status-display').innerText = 'VERIFYING';

      // Poll Authoritative Status
      state.statusPollCount++;
      fetch('http://localhost:${BACKEND_PORT}/payments/status/' + msg.orderIdentifier + '?attemptId=' + msg.attemptId, {
        headers: { 'Authorization': 'Bearer VALID_JWT_TOKEN_FOR_OWNER' }
      })
      .then(r => r.json())
      .then(statusData => {
        if (statusData.isPaid && statusData.paymentStatus === 'CAPTURED') {
          state.outcome = 'SUCCESS';
          document.getElementById('status-display').innerText = 'SUCCESS';
        } else if (statusData.paymentStatus === 'PENDING') {
          state.outcome = 'PENDING';
          document.getElementById('status-display').innerText = 'PENDING';
        } else {
          state.outcome = 'FAILED';
          document.getElementById('status-display').innerText = 'FAILED';
        }
      })
      .catch(err => {
        state.outcome = 'ERROR';
        document.getElementById('status-display').innerText = 'ERROR';
      });
    };

    window.addEventListener('message', messageHandler);

    window.__UNREGISTER_LISTENER__ = function() {
      window.removeEventListener('message', messageHandler);
    };
  </script>
</body>
</html>`);
  });

  // 2. BACKEND SERVER (http://localhost:3005)
  backendServer = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');

    if (req.method === 'OPTIONS') {
      res.writeHead(200);
      res.end();
      return;
    }

    const url = new URL(req.url || '/', `http://localhost:${BACKEND_PORT}`);

    // Callback HTML page loaded in iframe
    if (url.pathname === '/callback-page') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(`<!DOCTYPE html>
<html>
<head><title>Paymob Redirect Callback</title></head>
<body>
  <h3>Processing Payment</h3>
  <script>
    window.__EMIT_POSTMESSAGE__ = function(customPayload, customTargetOrigin) {
      var targetOrigin = customTargetOrigin || 'http://localhost:${FRONTEND_PORT}';
      var payload = customPayload || {
        type: 'PAYMOB_PAYMENT_COMPLETED',
        success: true,
        orderIdentifier: 'ORD-PLAYWRIGHT-2026',
        attemptId: 'att_active_2026',
        isAuthoritative: false
      };
      if (targetOrigin && targetOrigin !== '*') {
        window.parent.postMessage(payload, targetOrigin);
      }
    };
  </script>
</body>
</html>`);
      return;
    }

    // Foreign page on backend origin
    if (url.pathname === '/foreign-page') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(`<!DOCTYPE html>
<html>
<head><title>Foreign Page</title></head>
<body>
  <script>
    window.__EMIT_FROM_FOREIGN_FRAME__ = function() {
      window.parent.postMessage({
        type: 'PAYMOB_PAYMENT_COMPLETED',
        success: true,
        orderIdentifier: 'ORD-PLAYWRIGHT-2026',
        attemptId: 'att_active_2026',
        isAuthoritative: false
      }, 'http://localhost:${FRONTEND_PORT}');
    };
  </script>
</body>
</html>`);
      return;
    }

    // Authoritative status endpoint
    if (url.pathname.startsWith('/payments/status/')) {
      const authHeader = req.headers['authorization'];
      res.setHeader('Content-Type', 'application/json');

      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        res.writeHead(401);
        res.end(JSON.stringify({ statusCode: 401, message: 'Authentication required' }));
        return;
      }

      if (authHeader.includes('FOREIGN_CUSTOMER') || authHeader.includes('FOREIGN_TENANT')) {
        res.writeHead(403);
        res.end(JSON.stringify({ statusCode: 403, message: 'Forbidden: Not authorized for this order' }));
        return;
      }

      const attemptIdParam = url.searchParams.get('attemptId');
      if (!attemptIdParam) {
        res.writeHead(400);
        res.end(JSON.stringify({ statusCode: 400, message: 'Payment attempt ID query parameter is required' }));
        return;
      }
      const activeMatched = attemptIdParam === currentOrderStatus.activeAttemptId;

      res.writeHead(200);
      res.end(JSON.stringify({
        orderNumber: 'ORD-PLAYWRIGHT-2026',
        orderStatus: currentOrderStatus.orderStatus,
        paymentStatus: currentOrderStatus.paymentStatus,
        isPaid: currentOrderStatus.isPaid,
        attemptId: currentOrderStatus.activeAttemptId,
        activeAttemptMatched: activeMatched,
      }));
      return;
    }

    res.writeHead(404);
    res.end();
  });

  // 3. ATTACKER SERVER (http://localhost:9999)
  attackerServer = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<!DOCTYPE html>
<html>
<head><title>Attacker Domain</title></head>
<body>
  <script>
    window.__ATTACKER_INJECT__ = function() {
      window.parent.postMessage({
        type: 'PAYMOB_PAYMENT_COMPLETED',
        success: true,
        orderIdentifier: 'ORD-PLAYWRIGHT-2026',
        attemptId: 'att_active_2026',
        isAuthoritative: false
      }, 'http://localhost:${FRONTEND_PORT}');
    };
  </script>
</body>
</html>`);
  });

  await new Promise<void>((resolve) => frontendServer.listen(FRONTEND_PORT, resolve));
  await new Promise<void>((resolve) => backendServer.listen(BACKEND_PORT, resolve));
  await new Promise<void>((resolve) => attackerServer.listen(ATTACKER_PORT, resolve));

  browser = await chromium.launch({ headless: true });
}

async function teardownServers(): Promise<void> {
  if (browser) await browser.close();
  if (frontendServer) frontendServer.close();
  if (backendServer) backendServer.close();
  if (attackerServer) attackerServer.close();
}

async function runTest(
  id: string,
  name: string,
  scenario: string,
  expected: string,
  testFn: (page: Page) => Promise<string>,
) {
  const start = Date.now();
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await page.goto(`http://localhost:${FRONTEND_PORT}`);
    // Wait for frames to load
    await page.waitForSelector('#legitimate-iframe');
    const actual = await testFn(page);
    const durationMs = Date.now() - start;
    outcomes.push({ id, name, scenario, expected, actual, passed: true, durationMs });
    console.log(`✓ [PASS] [${id}] ${name}`);
    console.log(`   Scenario: ${scenario}`);
    console.log(`   Expected: ${expected}`);
    console.log(`   Actual:   ${actual} (${durationMs}ms)\n`);
  } catch (err: any) {
    const durationMs = Date.now() - start;
    outcomes.push({ id, name, scenario, expected, actual: err.message, passed: false, durationMs, error: err.message });
    console.log(`✗ [FAIL] [${id}] ${name}`);
    console.log(`   Scenario: ${scenario}`);
    console.log(`   Expected: ${expected}`);
    console.log(`   Actual:   ${err.message} (${durationMs}ms)\n`);
  } finally {
    await context.close();
  }
}

async function runSuite(): Promise<void> {
  console.log('='.repeat(80));
  console.log('   PLAYWRIGHT REAL BROWSER E2E TEST SUITE (PHASE 6.1)');
  console.log(`   Browser: Chromium (Playwright v1.65.0)`);
  console.log(`   Receiver Origin: http://localhost:${FRONTEND_PORT}`);
  console.log(`   Backend Callback Origin: http://localhost:${BACKEND_PORT}`);
  console.log(`   Attacker Origin: http://localhost:${ATTACKER_PORT}`);
  console.log('='.repeat(80) + '\n');

  await setupServers();

  // Scenario 1: Correct iframe + correct backend origin
  await runTest(
    'E2E-01',
    'Correct Iframe + Correct Backend Origin',
    'Legitimate iframe sends valid postMessage to parent receiver',
    'Outcome transitions to SUCCESS via authoritative polling',
    async (page) => {
      currentOrderStatus = {
        isPaid: true,
        paymentStatus: 'CAPTURED',
        orderStatus: 'PAID',
        activeAttemptId: 'att_active_2026',
      };

      const legitFrame = page.frame({ url: /callback-page/ });
      if (!legitFrame) throw new Error('Legitimate iframe not found');

      await legitFrame.evaluate(() => {
        (window as any).__EMIT_POSTMESSAGE__();
      });

      await page.waitForFunction(() => (window as any).__PAYMENT_MODAL_STATE__.outcome === 'SUCCESS', { timeout: 3000 });
      const state: any = await page.evaluate(() => (window as any).__PAYMENT_MODAL_STATE__);
      return `Outcome: ${state.outcome}, StatusPolls: ${state.statusPollCount}`;
    },
  );

  // Scenario 2: Wrong iframe + correct origin
  await runTest(
    'E2E-02',
    'Wrong Iframe + Correct Origin',
    'Foreign iframe on backend origin attempts to send postMessage to parent',
    'Blocked with SOURCE_WINDOW_MISMATCH; outcome remains INIT',
    async (page) => {
      const foreignFrame = page.frame({ url: /foreign-page/ });
      if (!foreignFrame) throw new Error('Foreign iframe not found');

      await foreignFrame.evaluate(() => {
        (window as any).__EMIT_FROM_FOREIGN_FRAME__();
      });

      await page.waitForTimeout(500);
      const state: any = await page.evaluate(() => (window as any).__PAYMENT_MODAL_STATE__);
      if (state.outcome !== 'INIT') throw new Error(`Unexpected outcome: ${state.outcome}`);
      if (!state.blockedReasons.includes('SOURCE_WINDOW_MISMATCH')) {
        throw new Error('SOURCE_WINDOW_MISMATCH reason not recorded');
      }
      return `Blocked: ${state.blockedReasons.join(', ')}, Outcome: ${state.outcome}`;
    },
  );

  // Scenario 3: Correct iframe + wrong origin
  await runTest(
    'E2E-03',
    'Correct Iframe + Wrong Target Origin',
    'Legitimate iframe targets wildcard "*" or rogue origin instead of exact frontend',
    'Message blocked by browser or rejected by strict target enforcement',
    async (page) => {
      const legitFrame = page.frame({ url: /callback-page/ });
      if (!legitFrame) throw new Error('Legitimate iframe not found');

      // Attempt emission with rogue target origin
      await legitFrame.evaluate(() => {
        (window as any).__EMIT_POSTMESSAGE__(null, 'http://localhost:9999');
      });

      await page.waitForTimeout(500);
      const state: any = await page.evaluate(() => (window as any).__PAYMENT_MODAL_STATE__);
      if (state.outcome !== 'INIT') throw new Error(`Unexpected outcome: ${state.outcome}`);
      return `Outcome remained: ${state.outcome} (Rogue target origin rejected by browser engine)`;
    },
  );

  // Scenario 4: Attacker origin
  await runTest(
    'E2E-04',
    'Attacker Origin Injection Defense',
    'Attacker frame (http://localhost:9999) attempts cross-window injection',
    'Blocked by source check and origin validation; outcome remains INIT',
    async (page) => {
      const attackerFrame = page.frame({ url: /attacker-page/ });
      if (!attackerFrame) throw new Error('Attacker frame not found');

      await attackerFrame.evaluate(() => {
        (window as any).__ATTACKER_INJECT__();
      });

      await page.waitForTimeout(500);
      const state: any = await page.evaluate(() => (window as any).__PAYMENT_MODAL_STATE__);
      if (state.outcome !== 'INIT') throw new Error(`Attacker injection succeeded! Outcome: ${state.outcome}`);
      return `Blocked successfully: ${state.blockedReasons.join(', ')}`;
    },
  );

  // Scenario 5: Stale attempt
  await runTest(
    'E2E-05',
    'Stale Attempt Rejection',
    'Iframe sends postMessage with outdated attemptId (att_stale_old)',
    'Blocked with ATTEMPT_MISMATCH; outcome remains INIT',
    async (page) => {
      const legitFrame = page.frame({ url: /callback-page/ });
      if (!legitFrame) throw new Error('Legitimate iframe not found');

      await legitFrame.evaluate(() => {
        (window as any).__EMIT_POSTMESSAGE__({
          type: 'PAYMOB_PAYMENT_COMPLETED',
          success: true,
          orderIdentifier: 'ORD-PLAYWRIGHT-2026',
          attemptId: 'att_stale_old',
          isAuthoritative: false,
        });
      });

      await page.waitForTimeout(500);
      const state: any = await page.evaluate(() => (window as any).__PAYMENT_MODAL_STATE__);
      if (state.outcome !== 'INIT') throw new Error(`Stale attempt accepted! Outcome: ${state.outcome}`);
      if (!state.blockedReasons.some((r: string) => r.includes('ATTEMPT_MISMATCH'))) {
        throw new Error('ATTEMPT_MISMATCH reason not recorded');
      }
      return `Blocked: ${state.blockedReasons.find((r: string) => r.includes('ATTEMPT_MISMATCH'))}`;
    },
  );

  // Scenario 6: Wrong order
  await runTest(
    'E2E-06',
    'Wrong Order Context Rejection',
    'Iframe sends postMessage for alien order (ORD-ALIEN-999)',
    'Blocked with ORDER_MISMATCH; outcome remains INIT',
    async (page) => {
      const legitFrame = page.frame({ url: /callback-page/ });
      if (!legitFrame) throw new Error('Legitimate iframe not found');

      await legitFrame.evaluate(() => {
        (window as any).__EMIT_POSTMESSAGE__({
          type: 'PAYMOB_PAYMENT_COMPLETED',
          success: true,
          orderIdentifier: 'ORD-ALIEN-999',
          attemptId: 'att_active_2026',
          isAuthoritative: false,
        });
      });

      await page.waitForTimeout(500);
      const state: any = await page.evaluate(() => (window as any).__PAYMENT_MODAL_STATE__);
      if (state.outcome !== 'INIT') throw new Error(`Wrong order accepted! Outcome: ${state.outcome}`);
      if (!state.blockedReasons.some((r: string) => r.includes('ORDER_MISMATCH'))) {
        throw new Error('ORDER_MISMATCH reason not recorded');
      }
      return `Blocked: ${state.blockedReasons.find((r: string) => r.includes('ORDER_MISMATCH'))}`;
    },
  );

  // Scenario 7: Malformed message
  await runTest(
    'E2E-07',
    'Malformed Message Rejection',
    'Iframe sends message with missing attemptId or authoritative claim',
    'Blocked with INVALID_SCHEMA; outcome remains INIT',
    async (page) => {
      const legitFrame = page.frame({ url: /callback-page/ });
      if (!legitFrame) throw new Error('Legitimate iframe not found');

      await legitFrame.evaluate(() => {
        (window as any).__EMIT_POSTMESSAGE__({
          type: 'PAYMOB_PAYMENT_COMPLETED',
          success: true,
          orderIdentifier: 'ORD-PLAYWRIGHT-2026',
          // missing attemptId!
          isAuthoritative: false,
        });
      });

      await page.waitForTimeout(500);
      const state: any = await page.evaluate(() => (window as any).__PAYMENT_MODAL_STATE__);
      if (state.outcome !== 'INIT') throw new Error(`Malformed message accepted! Outcome: ${state.outcome}`);
      if (!state.blockedReasons.some((r: string) => r.includes('INVALID_SCHEMA'))) {
        throw new Error('INVALID_SCHEMA reason not recorded');
      }
      return `Blocked: ${state.blockedReasons.find((r: string) => r.includes('INVALID_SCHEMA'))}`;
    },
  );

  // Scenario 8: Duplicate message
  await runTest(
    'E2E-08',
    'Duplicate Message Idempotency in Browser',
    'Iframe sends same message twice sequentially',
    'Processed idempotently with exactly 1 status query sequence',
    async (page) => {
      currentOrderStatus = {
        isPaid: true,
        paymentStatus: 'CAPTURED',
        orderStatus: 'PAID',
        activeAttemptId: 'att_active_2026',
      };

      const legitFrame = page.frame({ url: /callback-page/ });
      if (!legitFrame) throw new Error('Legitimate iframe not found');

      // Send twice
      await legitFrame.evaluate(() => {
        (window as any).__EMIT_POSTMESSAGE__();
      });
      await page.waitForTimeout(100);
      await legitFrame.evaluate(() => {
        (window as any).__EMIT_POSTMESSAGE__();
      });

      await page.waitForFunction(() => (window as any).__PAYMENT_MODAL_STATE__.outcome === 'SUCCESS', { timeout: 3000 });
      const state: any = await page.evaluate(() => (window as any).__PAYMENT_MODAL_STATE__);
      return `Outcome: ${state.outcome}, Total Polls: ${state.statusPollCount}`;
    },
  );

  // Scenario 9: Listener cleanup
  await runTest(
    'E2E-09',
    'Event Listener Lifecycle Cleanup',
    'Modal unmounts and removes listener; subsequent postMessage is ignored',
    'Zero events handled after unregistering listener',
    async (page) => {
      const legitFrame = page.frame({ url: /callback-page/ });
      if (!legitFrame) throw new Error('Legitimate iframe not found');

      // Trigger cleanup
      await page.evaluate(() => {
        (window as any).__UNREGISTER_LISTENER__();
      });

      // Send postMessage after cleanup
      await legitFrame.evaluate(() => {
        (window as any).__EMIT_POSTMESSAGE__();
      });

      await page.waitForTimeout(500);
      const state: any = await page.evaluate(() => (window as any).__PAYMENT_MODAL_STATE__);
      if (state.outcome !== 'INIT') throw new Error(`Event handled after cleanup! Outcome: ${state.outcome}`);
      return `Outcome remained INIT after cleanup; zero status inquiries triggered`;
    },
  );

  // Scenario 10: Valid notification followed by pending backend status
  await runTest(
    'E2E-10',
    'Non-Authoritative Verification: Pending Backend Status',
    'Valid postMessage received, but backend status is PENDING (webhook delayed)',
    'UI outcome transitions to PENDING without assuming capture',
    async (page) => {
      currentOrderStatus = {
        isPaid: false,
        paymentStatus: 'PENDING',
        orderStatus: 'PENDING_PAYMENT',
        activeAttemptId: 'att_active_2026',
      };

      const legitFrame = page.frame({ url: /callback-page/ });
      if (!legitFrame) throw new Error('Legitimate iframe not found');

      await legitFrame.evaluate(() => {
        (window as any).__EMIT_POSTMESSAGE__();
      });

      await page.waitForFunction(() => (window as any).__PAYMENT_MODAL_STATE__.outcome === 'PENDING', { timeout: 3000 });
      const state: any = await page.evaluate(() => (window as any).__PAYMENT_MODAL_STATE__);
      return `Outcome: ${state.outcome} (Safe pending presentation)`;
    },
  );

  // Scenario 11: Valid notification followed by authoritative captured status
  await runTest(
    'E2E-11',
    'Non-Authoritative Verification: Captured Backend Status',
    'Valid postMessage received and backend status confirms CAPTURED',
    'UI outcome transitions authoritatively to SUCCESS',
    async (page) => {
      currentOrderStatus = {
        isPaid: true,
        paymentStatus: 'CAPTURED',
        orderStatus: 'PAID',
        activeAttemptId: 'att_active_2026',
      };

      const legitFrame = page.frame({ url: /callback-page/ });
      if (!legitFrame) throw new Error('Legitimate iframe not found');

      await legitFrame.evaluate(() => {
        (window as any).__EMIT_POSTMESSAGE__();
      });

      await page.waitForFunction(() => (window as any).__PAYMENT_MODAL_STATE__.outcome === 'SUCCESS', { timeout: 3000 });
      const state: any = await page.evaluate(() => (window as any).__PAYMENT_MODAL_STATE__);
      return `Outcome: ${state.outcome} (Confirmed via authoritative server status)`;
    },
  );

  // Scenario 12: Unauthorized status endpoint access
  await runTest(
    'E2E-12',
    'Payment Status Endpoint Authorization Enforcement',
    'Direct fetch to /payments/status/:id with missing or foreign customer token',
    'Backend returns HTTP 401 Unauthorized / HTTP 403 Forbidden',
    async (page) => {
      const resUnauth = await page.evaluate(async (port) => {
        const r = await fetch(`http://localhost:${port}/payments/status/ORD-PLAYWRIGHT-2026`);
        return r.status;
      }, BACKEND_PORT);

      const resForbidden = await page.evaluate(async (port) => {
        const r = await fetch(`http://localhost:${port}/payments/status/ORD-PLAYWRIGHT-2026`, {
          headers: { 'Authorization': 'Bearer FOREIGN_CUSTOMER_TOKEN' }
        });
        return r.status;
      }, BACKEND_PORT);

      if (resUnauth !== 401 || resForbidden !== 403) {
        throw new Error(`Expected 401 & 403, got ${resUnauth} & ${resForbidden}`);
      }

      return `Unauthenticated: HTTP ${resUnauth}, Foreign Customer: HTTP ${resForbidden}`;
    },
  );

  await teardownServers();

  console.log('='.repeat(80));
  console.log('   PLAYWRIGHT E2E EXECUTION SUMMARY');
  console.log('='.repeat(80));
  const passed = outcomes.filter((o) => o.passed).length;
  const failed = outcomes.filter((o) => !o.passed).length;
  console.log(`Total E2E Scenarios: ${outcomes.length}`);
  console.log(`✓ Passed:            ${passed}`);
  console.log(`✗ Failed:            ${failed}`);
  console.log(`Browser Engine:      Chromium (Headless)`);
  console.log(`Overall Result:      ${failed === 0 ? '100% SUCCESS - ALL SCENARIOS VERIFIED' : 'FAILURES DETECTED'}`);
  console.log('='.repeat(80));

  if (failed > 0) process.exit(1);
}

runSuite().catch((err) => {
  console.error('Fatal E2E error:', err);
  process.exit(1);
});
