# Phase 5 — Customer Group 3D-6 Audit Log
# Batch 1A Final Remediation Design Lock

**Execution Mode:** AUTHORIZED IMPLEMENTATION & VERIFICATION  
**Phase:** Phase 5 — Customer Group 3D-6 Audit Log  
**Sub-Phase:** Batch 1A — Multi-Agent Security & Data Integrity Remediation  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Status:** DESIGN LOCKED & SIGNED OFF

---

## 1. Executive Summary & Scope Constraints

Following the previous verification gate verdict (`BATCH_1_PARTIALLY_CLOSED`), this Design Lock formally defines the architectural specifications and contracts to remediate all remaining Batch 1A findings:
1. **Cryptographic HMAC Keyring & Canonical Serialization:** Tamper-evident signing of all audit logs with key rotation, RFC 8785 canonical serialization, and constant-time verification.
2. **Authentication Security Event Producers:** End-to-end event emission for 7 authentication security lifecycle operations (`LOGIN_SUCCESS`, `LOGIN_FAILED`, `LOGOUT`, `PASSWORD_RESET_REQUEST`, `PASSWORD_RESET_CONFIRM`, `TOKEN_REJECTED`, `TOKENS_REVOKED`).
3. **Zero-Trust Multi-Tenant Attribution:** Complete elimination of untrusted `req.body.sellingEntityId` fallbacks, strictly enforcing tenant attribution from cryptographically verified JWT claims (`req.user.sellingEntityId`), authoritative creation responses (`resData.data._id`), and route params for Super Admins.
4. **Strict `previousState` Data Semantics:** Elimination of `req.body` conflation as previous state; omission on `CREATE`, explicit pre-mutation capture via decorator extractor or service layer on `UPDATE`/`DELETE`.
5. **Comprehensive 9-Pathway Immutability Engine:** Schema pre-hooks and repository method overrides blocking all Mongoose update/replace/delete operations, including `replaceOne`, `findOneAndReplace`, `bulkWrite`, and document instance `.save()` on modified existing documents.
6. **Delivery and Transaction Guarantees:** Pre-flight read idempotency deduplication to prevent WiredTiger session aborts on `E11000`, session propagation, and error preservation.

### Strict Scope Boundaries
- **Batch 1B Excluded:** Genuine HTTP E2E / Supertest network suites are deferred to Batch 1B.
- **Batch 2 Excluded:** Root `/audit-logs` endpoint redesign, frontend `AuditLogsPage` sync, export, and TTL/retention policies are deferred to Batch 2.
- **Financial Scopes Excluded:** Escrow, seller payouts, ledger semantics, Paymob webhooks, COD settlement, and wallet calculations remain 100% untouched.
- **Git Operations Prohibited:** No `git commit`, `git reset`, `git checkout`, `git stash`, `git clean`, or `git restore`.

---

## 2. Cryptographic HMAC Keyring & RFC 8785 Canonical Serialization

### 2.1 The Root Flaw in Replacer-Based Serialization
In ECMAScript §24.5.2, passing an array of keys as a replacer to `JSON.stringify(target, keys)` applies recursively as a property allowlist. Any nested object (e.g. `{ user: { role: 'admin' } }` or `{ address: { city: 'Cairo' } }`) whose nested property names are not present in the top-level keys array has its nested properties stripped to `{}`. This renders cryptographic signatures invalid across nested payloads.

### 2.2 RFC 8785 Canonical JSON Serializer Contract
All cryptographic hashing and signing must use a recursive, deterministic JSON canonicalizer conforming to RFC 8785 principles:
- **Object Key Sorting:** All object keys are sorted recursively in Unicode code-point order (`a.localeCompare(b)` / UTF-16 code unit ordering).
- **Date Normalization:** `Date` instances are normalized to ISO-8601 UTC strings (`toISOString()`).
- **ObjectId Normalization:** Mongoose `Types.ObjectId` instances are converted to 24-character hexadecimal strings.
- **Numeric Handling:** IEEE 754 floats are normalized, converting `-0` to `0`. `NaN` and `Infinity` are serialized as `null`.
- **Undefined & Function Stripping:** Undefined properties, symbol keys, and functions are excluded from serialization.
- **Buffer & Binary Data:** Converted to hex strings or redacted tokens.

```typescript
export function canonicalizeJson(val: any): string {
  if (val === null || typeof val !== 'object') {
    if (typeof val === 'number') {
      if (Object.is(val, -0)) return '0';
      if (!Number.isFinite(val)) return 'null';
    }
    return JSON.stringify(val);
  }
  if (val instanceof Date) {
    return JSON.stringify(val.toISOString());
  }
  if (typeof val.toHexString === 'function') {
    return JSON.stringify(val.toHexString());
  }
  if (Array.isArray(val)) {
    return '[' + val.map((item) => canonicalizeJson(item) ?? 'null').join(',') + ']';
  }
  const keys = Object.keys(val).sort();
  const entries: string[] = [];
  for (const key of keys) {
    const propVal = val[key];
    if (propVal !== undefined && typeof propVal !== 'function' && typeof propVal !== 'symbol') {
      entries.push(`${JSON.stringify(key)}:${canonicalizeJson(propVal)}`);
    }
  }
  return '{' + entries.join(',') + '}';
}
```

### 2.3 Signature Envelope & Keyring Architecture
Every audit log record contains:
- `hmacSignature?: string`: Hex-encoded HMAC-SHA256 digest over the canonical envelope.
- `keyVersion?: string`: Active key identifier (e.g., `'v1'`, `'v2'`).
- `signatureAlgorithm?: string`: Fixed to `'HMAC-SHA256'`.
- `signedAt?: Date`: Timestamp when the cryptographic signature was computed.

#### Signed Fields Canonical Tuple
The HMAC is computed over a canonical object composed of the immutable fields:
```typescript
const signableEnvelope = {
  action: doc.action,
  actorId: doc.actorId ? doc.actorId.toString() : null,
  actorType: doc.actorType,
  correlationId: doc.correlationId || null,
  idempotencyKey: doc.idempotencyKey || null,
  idempotencyNamespace: doc.idempotencyNamespace || null,
  ipAddress: doc.ipAddress || null,
  newState: doc.newState || null,
  origin: doc.origin || null,
  previousState: doc.previousState || null,
  sellingEntityId: doc.sellingEntityId ? doc.sellingEntityId.toString() : null,
  targetEntity: doc.targetEntity,
  targetId: String(doc.targetId),
  tenantScope: doc.tenantScope,
};
```

#### Keyring Resolution & Rotation
- Primary Secret: `AUDIT_HMAC_SECRET` (defaults to active key, e.g. `'v1'`).
- Keyring Secret Map: `AUDIT_HMAC_KEYRING` (JSON string mapping key versions to secrets, e.g. `{"v1": "secret-1", "v2": "secret-2"}`).
- Signing Epoch: `AUDIT_SIGNING_EPOCH` (ISO date string). Records created prior to epoch without signature are categorized as `LEGACY_UNSIGNED`. Records created after epoch without signature are categorized as `DOWNGRADE_ATTACK_REJECTED`.
- Verification Tri-State Output:
  - `status: 'VALID'`: HMAC computed using key version matches stored signature via `crypto.timingSafeEqual`.
  - `status: 'TAMPERED'`: Stored signature does not match computed HMAC.
  - `status: 'LEGACY_UNSIGNED'`: Log predates signing epoch and contains no signature.
  - `status: 'DOWNGRADE_ATTACK_REJECTED'`: Log was created post-epoch but lacks signature.
  - `status: 'UNKNOWN_KEY'`: Key version is not present in keyring.

---

## 3. Authentication Security Event Producers

All 7 security audit actions defined in `AuditActionEnum` must be produced directly from `AuthController` and `AuthService`:

| Action | Producer Site | Actor | Target Entity / ID | Redaction Rule |
| :--- | :--- | :--- | :--- | :--- |
| `LOGIN_SUCCESS` | `AuthService.login` | Authenticated User ID | `User` / `user._id` | Passwords, tokens, OTPs redacted; metadata logs IP, device, tenant |
| `LOGIN_FAILED` | `AuthService.login` catch / mismatch | ANONYMOUS / Null | `User` / `email` (or `UNKNOWN`) | Passwords, plaintext credentials completely stripped |
| `LOGOUT` | `AuthService.logout` | Authenticated User ID | `Session` / `sessionId` | Session tokens stripped |
| `LOGOUT_ALL` / `TOKENS_REVOKED` | `AuthService.logoutAllDevices` | Authenticated User ID | `User` / `userId` | Reason logged; session hashes stripped |
| `PASSWORD_RESET_REQUEST` | `AuthService.forgotPassword` | ANONYMOUS / Target User | `User` / `email` | Raw OTP omitted; only hashed representation in cache |
| `PASSWORD_RESET_CONFIRM` | `AuthService.resetPassword` | Authenticated / Reset User | `User` / `user._id` | Passwords stripped; session revocation audited |
| `TOKEN_REJECTED` | `ResetTokenGuard` & `AuthenticationGuard` | ANONYMOUS / Extracted ID | `Token` / `jti` | Token signature/secret stripped; rejection reason logged |

---

## 4. Zero-Trust Multi-Tenant Attribution Architecture

### 4.1 Vulnerability Elimination
`AuditLogInterceptor` previously had:
```typescript
const sellingEntityId =
  req.user?.sellingEntityId ||
  req.params?.sellingEntityId ||
  req.body?.sellingEntityId ||
  undefined;
```
And `resolveTargetId`:
```typescript
if (req.body?.sellingEntityId) return String(req.body.sellingEntityId);
```
Allowing a malicious user to supply `req.body.sellingEntityId: "<victim_tenant>"` and attribute unauthorized activity to another tenant, or bypass tenant isolation filters.

### 4.2 Zero-Trust Attribution Hierarchy
1. **Authenticated JWT Token (`req.user.sellingEntityId`):** The cryptographically verified claim from `AuthenticationGuard` is the authoritative source for seller actions.
2. **Authoritative Response Data (`resData.data._id` / `resData.sellingEntity.id`):** For entity creation endpoints (e.g. `register-seller` or merchant entity creation), tenant ID is derived from the verified persisted response, never the unverified request body.
3. **Verified Admin Route Parameter (`req.params.sellingEntityId`):** Only respected if the caller is an authenticated `SUPER_ADMIN` or `ADMIN`.
4. **Untrusted Request Body (`req.body.sellingEntityId`):** **STRICTLY PROHIBITED AND REMOVED.**
5. **Default Scope:** When no selling entity is authoritatively verified, `tenantScope` defaults to `'GLOBAL'` and `sellingEntityId` is `null`.

---

## 5. Strict `previousState` Data Semantics Contract

### 5.1 The Semantic Distortion
Previously, `AuditLogInterceptor` captured `previousState = this.sanitizeState(req.body)`.
- On `CREATE` (e.g., `POST /products`), this asserted that the entity already existed in the database before creation with attributes identical to the incoming payload.
- On `UPDATE` (e.g., `PATCH /products/:id`), this asserted that the previous state was the delta sent by the client, discarding the actual database state before mutation.

### 5.2 Corrected Contract
- **On `CREATE` Actions:** `previousState` is strictly `undefined` (omitted).
- **On `UPDATE` / `DELETE` Actions:**
  - If `@Auditable` provides a `previousStateExtractor: (req) => Promise<Record<string, any>>`, it is invoked before handler execution to retrieve the pre-mutation database document.
  - If no extractor is configured, `previousState` is strictly `undefined`. `req.body` is never used as `previousState`.
  - The incoming client delta, if relevant, is audited as part of `newState` or captured in service-level audit calls.

---

## 6. Comprehensive 9-Pathway Immutability Engine

Mongoose and MongoDB provide multiple update and delete avenues that must be blocked at both schema pre-hook and repository override levels:

1. `updateOne`
2. `updateMany`
3. `findOneAndUpdate`
4. `replaceOne`
5. `findOneAndReplace`
6. `deleteOne`
7. `deleteMany`
8. `findOneAndDelete`
9. `bulkWrite`
10. Document Instance Mutation (`doc.save()` on existing document where `!this.isNew`)

### 6.1 Schema Pre-Hooks
```typescript
const immutableQueryOps = [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'findOneAndReplace',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
];

for (const op of immutableQueryOps) {
  AuditLogSchema.pre(op as any, function (this: any, next: (err?: Error) => void) {
    next(new ForbiddenException(`AuditLog records are immutable: ${op} is prohibited.`));
  });
}

AuditLogSchema.pre('save', function (next) {
  if (!this.isNew) {
    return next(new ForbiddenException('AuditLog records are immutable and cannot be modified.'));
  }
  next();
});
```

### 6.2 Repository Overrides
`AuditLogRepo` overrides all mutating methods from `AbstractRepo` and Mongoose `Model`, throwing `ForbiddenException`:
- `updateOne`
- `updateMany`
- `findOneAndUpdate`
- `replaceOne`
- `findOneAndReplace`
- `deleteOne`
- `deleteMany`
- `findOneAndDelete`
- `bulkWrite`

---

## 7. Transaction Guarantees & Pre-flight Idempotency

### 7.1 WiredTiger Session Abort on `E11000`
In MongoDB WiredTiger, executing `create()` inside an active transaction (`ClientSession`) that results in duplicate key error `E11000` immediately aborts the active transaction at the database engine level. Catching the error in Node.js does not restore transaction viability; any subsequent write aborts with `Transaction ... has been aborted`.

### 7.2 Pre-flight Read Deduplication
To preserve the `ClientSession`, `AuditService.logAction` performs a pre-flight query if an `idempotencyKey` is provided:
```typescript
if (dto.idempotencyKey) {
  const existing = await this.auditLogRepo.getOne(
    {
      idempotencyNamespace,
      idempotencyKey: dto.idempotencyKey,
      action: dto.action,
      targetEntity: dto.targetEntity,
      targetId: String(dto.targetId || 'N/A'),
    },
    undefined,
    options?.session ? { session: options.session } : undefined,
  );
  if (existing) {
    // Validate actor and payload consistency...
    return existing;
  }
}
```
If a race condition causes an insert conflict on `E11000`, the catch block verifies whether a session is active and provides clean resolution.

---

## 8. Gate Sign-off & Verification Criteria

Batch 1A is verified and complete when:
1. `CUSTOMER_GROUP3D6_BATCH1A_DESIGN_LOCK.md` is signed off.
2. `CUSTOMER_GROUP3D6_BATCH1A_TEST_MATRIX.md` defines 28 granular test scenarios covering all 8 angles.
3. All code modifications are implemented and verified without breaking any baseline requirements.
4. Comprehensive test suite `audit-batch1a-remediation.spec.ts` passes with 100% success.
5. Clean TypeScript compilation (`npm run build`).
6. Zero git mutations performed; baseline checkpoint `7697a83c762d5635d55bd5e86c1920057f6f6f56` strictly preserved.
