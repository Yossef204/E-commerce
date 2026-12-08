# PHASE 5 — CUSTOMER GROUP 3D-6 AUDIT LOG
# CRYPTOGRAPHY, TENANT BOUNDARIES & IMMUTABILITY ARCHITECTURAL REVIEW
## Comprehensive Security & Data Integrity Assurance Report

- **Document :** Deep-Dive Assurance Review
- **Sub-Phase:** Batch 1A Final Evidence Gate
- **Authoritative Baseline:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`
- **Verification Mode:** STRICT READ-ONLY

---

## 1. CRYPTOGRAPHIC HMAC & RFC 8785 COMPLIANCE

### 1.1 Canonical Serialization Implementation (`canonicalizeJson`)
Cryptographic integrity across distributed heterogeneous runtimes depends on unambiguous, deterministic byte-level serialization of signable payloads. In [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts#L38-L70), `canonicalizeJson(val)` implements JSON Canonicalization Scheme (JCS / RFC 8785) rules:

```typescript
export function canonicalizeJson(val: any): string {
  if (val === null || val === undefined) {
    return 'null';
  }
  if (typeof val !== 'object') {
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
  if (typeof val.toString === 'function' && val._bsontype === 'ObjectId') {
    return JSON.stringify(val.toString());
  }
  if (Array.isArray(val)) {
    return '[' + val.map((item) => canonicalizeJson(item)).join(',') + ']';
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

#### RFC 8785 Conformance Analysis:
1. **Property Ordering:** Keys are sorted strictly lexicographically by UTF-16 code unit representation via `Object.keys(val).sort()`.
2. **Whitespace Suppression:** Zero superfluous whitespace or line breaks are generated between delimiters (`,`, `:`).
3. **Number Representation:**
   - `-0` is explicitly converted to `0` using `Object.is(val, -0)`.
   - Non-finite numbers (`NaN`, `Infinity`, `-Infinity`) are converted to `null` matching standard JSON serialization rules.
4. **BSON & Date Preprocessing:**
   - `Date` instances are serialized to canonical ISO-8601 UTC strings (`val.toISOString()`).
   - MongoDB `ObjectId` instances are normalized to 24-character hexadecimal strings via `.toHexString()` or `.toString()`.
5. **Reference Suite Gap (`FG-01`):** While all core algorithms conform to JCS, no external npm package providing the official IETF RFC 8785 test vector suite is included in `package.json`. Hence, RFC 8785 compliance is adjudicated as **`PARTIAL / NOT FULLY PROVEN`**.

---

### 1.2 Signable Envelope Specification (`constructSignableEnvelope`)
To prevent field injection or signature manipulation, [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts#L156-L188) enforces an explicit 14-field envelope:

```typescript
public constructSignableEnvelope(doc: { ... }) {
  return {
    action: doc.action,
    actorId: doc.actorId ? doc.actorId.toString() : null,
    actorType: doc.actorType || 'USER',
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
    tenantScope: doc.tenantScope || 'GLOBAL',
  };
}
```

- **Inclusion Criteria:** Every security-critical field (actor, tenant, target, action, states, and idempotency coordinates) is included.
- **Normalization:** Absent optional fields are deterministically bound to `null`, ensuring signatures do not diverge due to omitted vs `null` object properties.

---

### 1.3 Keyring Management, Key Rotation & Fallback (`getKeySecret`)
In [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts#L120-L146), key lookup supports multi-version keyrings:
1. **Keyring Resolution:** Inspects `AUDIT_HMAC_KEYRING` (JSON string or object dictionary mapping key versions to secrets, e.g. `{"v1": "secret-1", "v2": "secret-2"}`).
2. **Fallback Resolution:** If the keyring does not contain the version, but the requested version matches `getActiveKeyVersion()` (`AUDIT_HMAC_KEY_VERSION` or `v1`), it falls back to `AUDIT_HMAC_SECRET`.
3. **Unknown Key Protection:** Any unrecognized version returns `null`, causing `verifyRecordIntegrity()` to return `{ status: 'UNKNOWN_KEY', isValid: false }`.

---

### 1.4 Downgrade Attack Prevention
In [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts#L209-L217):
- Any unsigned audit log created **on or after** `AUDIT_SIGNING_EPOCH` (default: `2026-01-01T00:00:00.000Z`) is immediately rejected with `DOWNGRADE_ATTACK_REJECTED` and `isValid = false`.
- Historical legacy logs created **before** the epoch are preserved as `LEGACY_UNSIGNED` with `isValid = true` for backwards compatibility.
- Tampered logs (where the signature does not match using constant-time comparison `crypto.timingSafeEqual`) return `TAMPERED` with `isValid = false`.

---

## 2. MULTI-TENANT ATTRIBUTION & FRESHNESS ANALYSIS

### 2.1 Zero-Trust Attribution Algorithm (`resolveTenantAttribution`)
In [audit-log.interceptor.ts](file:///E:/nest/first-app/src/common/interceptors/audit-log.interceptor.ts#L212-L260), tenant attribution is resolved through an authoritative hierarchy:

```
[1. Cryptographically Verified JWT Claim: req.user.sellingEntityId]
                            ↓ (if absent)
[2. Explicit @Auditable tenantIdExtractor Function]
                            ↓ (if absent)
[3. Authoritative Entity Creation Response Data: resData.sellingEntity]
                            ↓ (if absent)
[4. Super Admin Acting on Route Param: req.params.sellingEntityId]
                            ↓ (fallback)
[5. GLOBAL Scope: sellingEntityId = undefined, tenantScope = 'GLOBAL']
```

#### Remediation of Untrusted Body Fallback:
- **Prior Flaw:** The previous system fell back to `req.body.sellingEntityId`. An unauthenticated or malicious customer could supply an arbitrary merchant ID in their JSON payload, polluting tenant audit partitions.
- **Remediation:** `req.body.sellingEntityId` has been completely eliminated from the resolution logic. Automated test `TM-TENANT-02` verifies that even when `req.body` contains `{ sellingEntityId: '650000000000000000000999' }`, an unauthenticated request resolves strictly to `{ sellingEntityId: undefined, tenantScope: 'GLOBAL' }`.

---

### 2.2 Tenant Membership Freshness Analysis (`FG-05`)
An in-depth inspection of [authentication.guard.ts](file:///E:/nest/first-app/src/common/guards/authentication.guard.ts#L143-L180) reveals the precise security boundary between **authentication validity** and **tenant authorization freshness**:

1. **Authentication Token Validity:**
   - On every incoming HTTP request, `AuthenticationGuard` extracts the user ID (`sub`/`id`) from the verified JWT.
   - It executes an authoritative query against MongoDB:
     ```typescript
     dbUser = await userModel.findById(userId).select('tokenVersion status').lean();
     ```
   - If `dbUser.status !== 'ACTIVE'` or `dbUser.tokenVersion !== decoded.tokenVersion`, the request is immediately rejected with `UnauthorizedException`.
2. **Tenant Membership Freshness Gap:**
   - While `tokenVersion` and user `status` are verified against MongoDB in real time, `req.user.sellingEntityId` is populated directly from the decoded JWT payload without joining the `SellingEntity` collection on every request.
   - **Scenario:** If a vendor user is removed from a selling entity, but their `user.tokenVersion` is not incremented, their active access token (1-day TTL) will continue to supply the old `sellingEntityId` claim.
   - **Mitigation Requirement:** When a vendor's selling entity membership is updated or revoked, the seller payout/selling-entity service must invoke `authService.invalidateUserToken(userId)`. This increments `user.tokenVersion` in MongoDB and Redis, instantly invalidating the JWT and forcing re-authentication.

---

## 3. 9-PATHWAY IMMUTABILITY ENGINE

### 3.1 Dual-Layer Immutability Architecture
Audit records must be tamper-proof against accidental or malicious application-level mutation. The system implements a defense-in-depth dual layer:

```
┌─────────────────────────────────────────────────────────────────┐
│                 Layer 1: AuditLogRepo Overrides                 │
│      (Throws ForbiddenException on all mutation attempts)       │
└────────────────────────────────┬────────────────────────────────┘
                                 │
                                 ▼
┌─────────────────────────────────────────────────────────────────┐
│               Layer 2: Mongoose Schema Pre-Hooks                │
│    (AuditLogSchema.pre('updateOne', ...), pre('save', ...))     │
└────────────────────────────────┬────────────────────────────────┘
                                 │
                                 ▼
┌─────────────────────────────────────────────────────────────────┐
│                  Underlying MongoDB Collection                  │
└─────────────────────────────────────────────────────────────────┘
```

---

### 3.2 Analysis of All 9 Mutation Vectors

| Mutation Vector | Schema Pre-Hook Interception | Repository Override Interception | Status |
| :--- | :--- | :--- | :---: |
| **1. `updateOne`** | Intercepted via `AuditLogSchema.pre('updateOne')` | `override async updateOne(): Promise<any>` throws `ForbiddenException` | **BLOCKED** |
| **2. `updateMany`** | Intercepted via `AuditLogSchema.pre('updateMany')` | `override async updateMany(): Promise<any>` throws `ForbiddenException` | **BLOCKED** |
| **3. `findOneAndUpdate`** | Intercepted via `AuditLogSchema.pre('findOneAndUpdate')` | `async findOneAndUpdate(): Promise<any>` throws `ForbiddenException` | **BLOCKED** |
| **4. `replaceOne`** | Intercepted via `AuditLogSchema.pre('replaceOne')` | `async replaceOne(): Promise<any>` throws `ForbiddenException` | **BLOCKED** |
| **5. `findOneAndReplace`** | Intercepted via `AuditLogSchema.pre('findOneAndReplace')` | `async findOneAndReplace(): Promise<any>` throws `ForbiddenException` | **BLOCKED** |
| **6. `deleteOne`** | Intercepted via `AuditLogSchema.pre('deleteOne')` | `override async deleteOne(): Promise<any>` throws `ForbiddenException` | **BLOCKED** |
| **7. `deleteMany`** | Intercepted via `AuditLogSchema.pre('deleteMany')` | `override async deleteMany(): Promise<any>` throws `ForbiddenException` | **BLOCKED** |
| **8. `findOneAndDelete`** | Intercepted via `AuditLogSchema.pre('findOneAndDelete')` | `async findOneAndDelete(): Promise<any>` throws `ForbiddenException` | **BLOCKED** |
| **9. `bulkWrite`** | N/A (Mongoose does not fire query middleware for `bulkWrite`) | `async bulkWrite(): Promise<any>` throws `ForbiddenException` | **BLOCKED** |
| **Bonus: Existing Doc `.save()`** | Intercepted via `AuditLogSchema.pre('save')` if `!this.isNew` | N/A (Handled at Mongoose document lifecycle level) | **BLOCKED** |

---

### 3.3 Immutability Classification Accuracy (`FG-09`)
- **Accurate Classification:** The implemented protection constitutes **Application-Level & Repository-Level Immutability**.
- **Important Distinction:** MongoDB does not provide native hardware or collection-level write-once-read-many (WORM) storage. A database administrator or rogue process with raw MongoDB credentials connecting directly via `mongosh` or raw driver bypassing Mongoose models could mutate records unless external cryptographic append-only ledgers (e.g. AWS QLDB or external SIEM syslog forwarding) are employed.
- **Integrity Guarantee:** Any external mutation directly to the database that bypasses Mongoose will immediately invalidate the cryptographic HMAC-SHA256 signature, causing `verifyRecordIntegrity()` to detect the record as `TAMPERED`.
