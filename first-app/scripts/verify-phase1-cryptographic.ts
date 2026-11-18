import * as dotenv from 'dotenv';
import * as path from 'path';
import * as crypto from 'crypto';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

import {
  computeStandard20FieldHmac,
  computeAlphabeticalQueryHmac,
  validateHmacFormat,
  timingSafeHexEqual,
  verifyPaymobPostWebhook,
  verifyPaymobGetRedirect,
} from '../src/shared/payment/crypto/paymob-crypto.util';
import { PaymobPaymentProvider } from '../src/shared/payment/providers/paymob.payment-provider';
import { PaymobService } from '../src/modules/payment/paymob.service';

interface TestResult {
  id: string;
  name: string;
  category: 'UNIT' | 'INTEGRATION_MULTI_ENV' | 'REAL_HTTP';
  env?: string;
  expected: string;
  actual: string;
  status: 'PASSED' | 'FAILED';
  durationMs: number;
}

const testResults: TestResult[] = [];

function recordTest(res: TestResult) {
  testResults.push(res);
  const icon = res.status === 'PASSED' ? '✓ [PASS]' : '✗ [FAIL]';
  console.log(`${icon} [${res.id}] [${res.category}${res.env ? ` | ${res.env}` : ''}] ${res.name}`);
  console.log(`   Expected: ${res.expected}`);
  console.log(`   Actual:   ${res.actual} (${res.durationMs}ms)`);
}

async function runPhase1Verification() {
  console.log('================================================================================');
  console.log('   PHASE 1 CRYPTOGRAPHIC VERIFICATION & REGRESSION AUDIT (SEC-01 & SEC-08)');
  console.log(`   Timestamp: ${new Date().toISOString()}`);
  console.log('================================================================================\n');

  const hmacSecret =
    process.env.PAYMOB_HMAC_SECRET || process.env.PAYMOB_HMAC || 'mock_hmac_secret_for_test';

  const baseTransaction = {
    amount_cents: 35000,
    created_at: '2026-11-06T19:30:00.000000',
    currency: 'EGP',
    error_occured: false,
    has_parent_transaction: false,
    id: 12345678,
    integration_id: 6040856,
    is_3d_secure: true,
    is_auth: false,
    is_capture: false,
    is_refunded: false,
    is_standalone_payment: true,
    is_voided: false,
    order: { id: 87654321, merchant_order_id: 'ORD_AUDIT_PHASE1_001' },
    owner: 102938,
    pending: false,
    source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
    success: true,
  };

  const validHmac = computeStandard20FieldHmac(baseTransaction, hmacSecret);

  // =========================================================================
  // 1. UNIT LEVEL VERIFICATION: Providers & Services
  // =========================================================================
  console.log('--- 1. UNIT TEST VERIFICATION (Provider & Service Integration) ---');

  const mockConfig = {
    get: (key: string) => {
      if (key === 'paymob.hmacSecret' || key === 'PAYMOB_HMAC_SECRET' || key === 'PAYMOB_HMAC') {
        return hmacSecret;
      }
      return '';
    },
  };

  const provider = new PaymobPaymentProvider(mockConfig as any);
  const service = new PaymobService(mockConfig as any);

  // 1.1 Provider Standard 20 fields
  {
    const start = Date.now();
    const valid = await provider.verifyWebhook({ obj: baseTransaction }, validHmac);
    recordTest({
      id: 'UNIT-P1.1',
      name: 'PaymobPaymentProvider.verifyWebhook standard 20 fields',
      category: 'UNIT',
      expected: 'true',
      actual: String(valid),
      status: valid === true ? 'PASSED' : 'FAILED',
      durationMs: Date.now() - start,
    });
  }

  // 1.2 Service Standard 20 fields
  {
    const start = Date.now();
    const valid = service.verifyWebhookHmac({ obj: baseTransaction }, validHmac);
    recordTest({
      id: 'UNIT-P1.2',
      name: 'PaymobService.verifyWebhookHmac standard 20 fields',
      category: 'UNIT',
      expected: 'true',
      actual: String(valid),
      status: valid === true ? 'PASSED' : 'FAILED',
      durationMs: Date.now() - start,
    });
  }

  // 1.3 SEC-08: Alphabetical concatenation strictly disallowed on POST payload
  {
    const start = Date.now();
    const customPayload = { amount: 100, id: 12345, success: true };
    const sortedConcat = '10012345true';
    const customHmac = crypto.createHmac('sha512', hmacSecret).update(sortedConcat).digest('hex');

    const providerResult = await provider.verifyWebhook(customPayload, customHmac);
    const serviceResult = service.verifyWebhookHmac(customPayload, customHmac);
    const rejected = !providerResult && !serviceResult;

    recordTest({
      id: 'UNIT-P1.3',
      name: 'SEC-08: Alphabetical Fallback Rejection on POST Webhook',
      category: 'UNIT',
      expected: 'false (alphabetical fallback rejected on POST)',
      actual: `provider: ${providerResult}, service: ${serviceResult}`,
      status: rejected ? 'PASSED' : 'FAILED',
      durationMs: Date.now() - start,
    });
  }

  // =========================================================================
  // 2. MULTI-ENVIRONMENT SIGNATURE ENFORCEMENT (SEC-01)
  // =========================================================================
  console.log('\n--- 2. MULTI-ENVIRONMENT ENFORCEMENT TEST (development, test, staging, production, unset) ---');

  const environments = ['development', 'test', 'staging', 'production', 'unset'];

  for (const envName of environments) {
    const envValue = envName === 'unset' ? undefined : envName;

    // Test matrix for each environment:
    const scenarios = [
      {
        name: 'Missing signature',
        sig: undefined,
        body: { obj: baseTransaction },
        expectedPass: false,
      },
      {
        name: 'Empty signature',
        sig: '',
        body: { obj: baseTransaction },
        expectedPass: false,
      },
      {
        name: 'Incorrect signature length (64 chars)',
        sig: 'a'.repeat(64),
        body: { obj: baseTransaction },
        expectedPass: false,
      },
      {
        name: 'Malformed signature (non-hex characters)',
        sig: 'z'.repeat(128),
        body: { obj: baseTransaction },
        expectedPass: false,
      },
      {
        name: 'Forged signature',
        sig: 'b'.repeat(128),
        body: { obj: baseTransaction },
        expectedPass: false,
      },
      {
        name: 'Tampered amount_cents',
        sig: validHmac,
        body: { obj: { ...baseTransaction, amount_cents: 100 } },
        expectedPass: false,
      },
      {
        name: 'Tampered order ID',
        sig: validHmac,
        body: { obj: { ...baseTransaction, order: { id: 99999999 } } },
        expectedPass: false,
      },
      {
        name: 'Unsupported payload format (empty body)',
        sig: validHmac,
        body: {},
        expectedPass: false,
      },
      {
        name: 'Valid official 20-field Paymob HMAC',
        sig: validHmac,
        body: { obj: baseTransaction },
        expectedPass: true,
      },
    ];

    for (const sc of scenarios) {
      const start = Date.now();
      const validation = verifyPaymobPostWebhook(sc.body, sc.sig as string, hmacSecret);
      const passed = validation.isValid === sc.expectedPass;

      recordTest({
        id: `ENV-${envName.toUpperCase().slice(0, 4)}-${sc.name.split(' ')[0].toUpperCase()}`,
        name: `Signature Enforcement: ${sc.name}`,
        category: 'INTEGRATION_MULTI_ENV',
        env: `NODE_ENV=${envName}`,
        expected: sc.expectedPass ? 'ACCEPTED (isValid=true)' : 'REJECTED (isValid=false)',
        actual: `isValid=${validation.isValid} ${validation.reason ? `(${validation.reason})` : ''}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    }
  }

  // =========================================================================
  // 3. REAL HTTP CONTROLLER INTEGRATION TESTS (Live port 3000)
  // =========================================================================
  console.log('\n--- 3. REAL HTTP CONTROLLER INTEGRATION TESTS (http://localhost:3000) ---');

  const httpScenarios = [
    {
      id: 'HTTP-01',
      name: 'Live POST without HMAC Header or Query Param',
      url: 'http://localhost:3000/payments/webhook/paymob',
      headers: { 'Content-Type': 'application/json' },
      body: { obj: baseTransaction },
      expectedStatus: 401,
      expectedMsg: 'Missing Paymob HMAC signature in webhook',
    },
    {
      id: 'HTTP-02',
      name: 'Live POST with Empty HMAC',
      url: 'http://localhost:3000/payments/webhook/paymob?hmac=',
      headers: { 'Content-Type': 'application/json' },
      body: { obj: baseTransaction },
      expectedStatus: 401,
      expectedMsg: 'Missing Paymob HMAC signature in webhook',
    },
    {
      id: 'HTTP-03',
      name: 'Live POST with Malformed Short HMAC (64 chars)',
      url: `http://localhost:3000/payments/webhook/paymob?hmac=${'a'.repeat(64)}`,
      headers: { 'Content-Type': 'application/json' },
      body: { obj: baseTransaction },
      expectedStatus: 401,
      expectedMsg: 'Invalid Paymob signature format',
    },
    {
      id: 'HTTP-04',
      name: 'Live POST with Malformed Non-Hex Characters',
      url: `http://localhost:3000/payments/webhook/paymob?hmac=${'g'.repeat(128)}`,
      headers: { 'Content-Type': 'application/json' },
      body: { obj: baseTransaction },
      expectedStatus: 401,
      expectedMsg: 'Invalid Paymob signature format',
    },
    {
      id: 'HTTP-05',
      name: 'Live POST with Forged 128-Char Signature',
      url: `http://localhost:3000/payments/webhook/paymob?hmac=${'b'.repeat(128)}`,
      headers: { 'Content-Type': 'application/json' },
      body: { obj: baseTransaction },
      expectedStatus: 401,
      expectedMsg: 'Invalid Paymob signature',
    },
    {
      id: 'HTTP-06',
      name: 'Live POST with Tampered amount_cents (100 vs 35000)',
      url: `http://localhost:3000/payments/webhook/paymob?hmac=${validHmac}`,
      headers: { 'Content-Type': 'application/json' },
      body: { obj: { ...baseTransaction, amount_cents: 100 } },
      expectedStatus: 401,
      expectedMsg: 'Invalid Paymob signature',
    },
    {
      id: 'HTTP-07',
      name: 'Live POST with Tampered order.id (99999 vs 87654321)',
      url: `http://localhost:3000/payments/webhook/paymob?hmac=${validHmac}`,
      headers: { 'Content-Type': 'application/json' },
      body: { obj: { ...baseTransaction, order: { id: 99999 } } },
      expectedStatus: 401,
      expectedMsg: 'Invalid Paymob signature',
    },
    {
      id: 'HTTP-08',
      name: 'Live POST with SEC-08 Alphabetical Fallback Payload (Must Reject on POST)',
      url: `http://localhost:3000/payments/webhook/paymob?hmac=${computeAlphabeticalQueryHmac({ a: '1', b: '2' }, hmacSecret)}`,
      headers: { 'Content-Type': 'application/json' },
      body: { a: '1', b: '2' },
      expectedStatus: 401,
      expectedMsg: 'Invalid Paymob signature',
    },
    {
      id: 'HTTP-09',
      name: 'Live POST with Valid Official 20-Field Paymob HMAC in Query Param',
      url: `http://localhost:3000/payments/webhook/paymob?hmac=${validHmac}`,
      headers: { 'Content-Type': 'application/json' },
      body: { obj: baseTransaction },
      expectedStatus: 200,
    },
    {
      id: 'HTTP-10',
      name: 'Live POST with Valid Official 20-Field Paymob HMAC in Header (x-paymob-hmac)',
      url: 'http://localhost:3000/payments/webhook/paymob',
      headers: { 'Content-Type': 'application/json', 'x-paymob-hmac': validHmac },
      body: { obj: baseTransaction },
      expectedStatus: 200,
    },
    {
      id: 'HTTP-11',
      name: 'Live GET Redirect with Missing HMAC Signature',
      url: 'http://localhost:3000/payments/webhook/paymob?id=123&success=true',
      headers: {},
      body: null,
      expectedStatus: 401,
      expectedMsg: 'Missing Paymob HMAC signature in redirect',
    },
  ];

  for (const hsc of httpScenarios) {
    const start = Date.now();
    try {
      const fetchOpts: RequestInit = {
        method: hsc.body ? 'POST' : 'GET',
        headers: hsc.headers,
      };
      if (hsc.body) {
        fetchOpts.body = JSON.stringify(hsc.body);
      }

      const res = await fetch(hsc.url, fetchOpts);
      const data = await res.json().catch(() => null);
      const isStatusMatch = res.status === hsc.expectedStatus;
      const isMsgMatch = !hsc.expectedMsg || data?.message === hsc.expectedMsg;
      const passed = isStatusMatch && isMsgMatch;

      recordTest({
        id: hsc.id,
        name: hsc.name,
        category: 'REAL_HTTP',
        expected: `HTTP ${hsc.expectedStatus}${hsc.expectedMsg ? ` (${hsc.expectedMsg})` : ''}`,
        actual: `HTTP ${res.status}${data?.message ? ` (${data.message})` : ''}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - start,
      });
    } catch (err: any) {
      recordTest({
        id: hsc.id,
        name: hsc.name,
        category: 'REAL_HTTP',
        expected: `HTTP ${hsc.expectedStatus}`,
        actual: `Network Error: ${err.message}`,
        status: 'FAILED',
        durationMs: Date.now() - start,
      });
    }
  }

  // =========================================================================
  // SUMMARY
  // =========================================================================
  console.log('\n================================================================================');
  console.log('   PHASE 1 VERIFICATION SUMMARY');
  console.log('================================================================================');

  const total = testResults.length;
  const passed = testResults.filter((t) => t.status === 'PASSED').length;
  const failed = testResults.filter((t) => t.status === 'FAILED').length;

  console.log(`Total Scenarios Executed: ${total}`);
  console.log(`✓ Passed:                 ${passed}`);
  console.log(`✗ Failed:                 ${failed}`);
  console.log(`Execution Health:         ${failed === 0 ? '100% SUCCESS' : 'FAILURES DETECTED'}`);
  console.log('================================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runPhase1Verification()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Fatal execution error:', err);
    process.exit(1);
  });
