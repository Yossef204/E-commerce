# Phase 5 — Customer Group 3D-6 Audit Log
# Batch 1A Comprehensive Test Matrix (28 Scenarios)

**Execution Mode:** AUTHORIZED IMPLEMENTATION & VERIFICATION  
**Phase:** Phase 5 — Customer Group 3D-6 Audit Log  
**Sub-Phase:** Batch 1A — Multi-Agent Security & Data Integrity Remediation  
**Status:** SIGNED OFF & TARGETED FOR 100% PASS RATE

---

## 1. Test Architecture & Coverage Summary

The Batch 1A test matrix comprises **28 discrete, evidence-based verification scenarios** across 7 architectural focus areas:

| Area | Scenario Prefix | Count | Description |
| :--- | :--- | :---: | :--- |
| **A. Cryptographic HMAC & Keyring** | `TM-HMAC-01` – `06` | 6 | RFC 8785 canonical serialization, HMAC-SHA256 generation, verification, tampering detection, key rotation, downgrade defense |
| **B. Authentication Security Events** | `TM-AUTH-01` – `07` | 7 | Audit producers for `LOGIN_SUCCESS`, `LOGIN_FAILED`, `LOGOUT`, `LOGOUT_ALL`, `PASSWORD_RESET_REQUEST`, `PASSWORD_RESET_CONFIRM`, `TOKEN_REJECTED` |
| **C. Zero-Trust Tenant Attribution** | `TM-TENANT-01` – `04` | 4 | JWT authoritative claims, elimination of `req.body.sellingEntityId` spoofing, response data attribution, admin route params |
| **D. `previousState` Semantics** | `TM-PREV-01` – `03` | 3 | Omission on `CREATE`, execution of `previousStateExtractor` on `UPDATE`, omission when extractor absent |
| **E. 9-Pathway Immutability Engine** | `TM-IMMUT-01` – `04` | 4 | Schema pre-hooks (`replaceOne`, `findOneAndReplace`, `delete*`), repo overrides (`bulkWrite`), document instance `.save()` on `!isNew` |
| **F. Transaction & Reliability** | `TM-TXN-01` – `02` | 2 | Pre-flight idempotency read preventing WiredTiger session aborts on `E11000`, session forwarding |
| **G. Redaction & Regression Safety** | `TM-REGR-01` – `02` | 2 | Deep sanitization of passwords, OTPs, and tokens; preservation of pagination and tenant scoping queries |

---

## 2. Granular Scenario Specification

### Group A: Cryptographic HMAC & Keyring Verification
| ID | Scenario Name | Test Steps | Expected Outcome |
| :--- | :--- | :--- | :--- |
| **TM-HMAC-01** | RFC 8785 Canonical JSON Serialization | Pass nested objects with unsorted keys, Date instances, ObjectIds, and IEEE 754 floats to `canonicalizeJson`. | Output is strictly lexicographically sorted, Date is ISO string, ObjectId is hex string, floats normalized, undefined keys omitted. |
| **TM-HMAC-02** | Valid HMAC-SHA256 Signature Generation | Call `AuditService.logAction` with valid audit DTO under active keyring key `'v1'`. | Record is created with `hmacSignature`, `keyVersion: 'v1'`, `signatureAlgorithm: 'HMAC-SHA256'`, `signedAt: Date`. |
| **TM-HMAC-03** | Tampering Detection (`verifyRecordIntegrity`) | Tamper with `newState`, `action`, or `actorId` on a signed audit record and verify. | `verifyRecordIntegrity(log)` returns `{ status: 'TAMPERED', isValid: false }`. |
| **TM-HMAC-04** | Keyring Rotation Verification | Sign record with `'v1'`. Rotate active key to `'v2'` in keyring while keeping `'v1'` in historical map. Verify `'v1'` record. | `verifyRecordIntegrity(log)` returns `{ status: 'VALID', isValid: true }` matching historical key. |
| **TM-HMAC-05** | Legacy Unsigned Record Handling | Verify log record created prior to `AUDIT_SIGNING_EPOCH` without signature. | Returns `{ status: 'LEGACY_UNSIGNED', isValid: true }`. |
| **TM-HMAC-06** | Downgrade Attack Rejection | Verify log record created after `AUDIT_SIGNING_EPOCH` that lacks an HMAC signature. | Returns `{ status: 'DOWNGRADE_ATTACK_REJECTED', isValid: false }`. |

### Group B: Authentication Security Event Producers
| ID | Scenario Name | Test Steps | Expected Outcome |
| :--- | :--- | :--- | :--- |
| **TM-AUTH-01** | `LOGIN_SUCCESS` Audit Production | Execute successful login in `AuthService.login`. | Emits `LOGIN_SUCCESS` audit log with actor `user._id`, target `User`, sanitized metadata, passwords/tokens redacted. |
| **TM-AUTH-02** | `LOGIN_FAILED` Audit Production | Execute failed login (invalid password or non-existent user) in `AuthService.login`. | Emits `LOGIN_FAILED` audit log with actor `ANONYMOUS`, target `User`, reason recorded, password omitted. |
| **TM-AUTH-03** | `LOGOUT` Audit Production | Execute session logout in `AuthService.logout`. | Emits `LOGOUT` audit log with actor `userId`, target `Session`, sessionId as `targetId`. |
| **TM-AUTH-04** | `LOGOUT_ALL` / `TOKENS_REVOKED` | Execute `AuthService.logoutAllDevices`. | Emits `TOKENS_REVOKED` audit log with actor `userId`, target `User`, reason `USER_LOGOUT_ALL`. |
| **TM-AUTH-05** | `PASSWORD_RESET_REQUEST` | Execute `AuthService.forgotPassword` with valid user email. | Emits `PASSWORD_RESET_REQUEST` audit log for target `email`; raw OTP is strictly not logged. |
| **TM-AUTH-06** | `PASSWORD_RESET_CONFIRM` | Execute `AuthService.resetPassword` with valid token/password. | Emits `PASSWORD_RESET_CONFIRM` audit log; plaintext password strictly stripped. |
| **TM-AUTH-07** | `TOKEN_REJECTED` | Trigger expired/malformed token rejection in `ResetTokenGuard` or `AuthenticationGuard`. | Emits `TOKEN_REJECTED` audit log recording rejection reason; token signature redacted. |

### Group C: Zero-Trust Multi-Tenant Attribution
| ID | Scenario Name | Test Steps | Expected Outcome |
| :--- | :--- | :--- | :--- |
| **TM-TENANT-01** | Verified JWT Claims Attribution | Request with `req.user.sellingEntityId: 'tenant-123'`. | Audit log records `sellingEntityId: 'tenant-123'`, `tenantScope: 'SELLING_ENTITY'`. |
| **TM-TENANT-02** | Body Spoofing Prevention | Malicious caller submits `req.body.sellingEntityId: 'victim-456'` without authenticated JWT claim. | Audit log strictly ignores `req.body.sellingEntityId`, recording `tenantScope: 'GLOBAL'`, `sellingEntityId: null`. |
| **TM-TENANT-03** | Response Data Tenant Derivation | Registration or creation endpoint returns `resData.sellingEntity.id: 'new-tenant-789'`. | Interceptor extracts tenant attribution from authoritative response data. |
| **TM-TENANT-04** | Super Admin Route Param Access | Authenticated Super Admin invokes route with `req.params.sellingEntityId: 'tenant-001'`. | Route param is trusted solely due to verified Super Admin identity. |

### Group D: Strict `previousState` Data Semantics
| ID | Scenario Name | Test Steps | Expected Outcome |
| :--- | :--- | :--- | :--- |
| **TM-PREV-01** | Omission on `CREATE` Actions | Execute endpoint with `@Auditable({ action: AuditActionEnum.CREATE })` and non-empty `req.body`. | Audit log has `previousState: undefined`. `req.body` is not recorded as previous state. |
| **TM-PREV-02** | Extractor Execution on `UPDATE` | Configure `@Auditable({ action: AuditActionEnum.UPDATE, previousStateExtractor: (req) => mockDbDoc })`. | Interceptor calls extractor; audit log records genuine pre-mutation database state. |
| **TM-PREV-03** | Omission When Extractor Absent | Execute `UPDATE` endpoint without `previousStateExtractor`. | Audit log has `previousState: undefined`. `req.body` is never used as fallback. |

### Group E: 9-Pathway Immutability Engine
| ID | Scenario Name | Test Steps | Expected Outcome |
| :--- | :--- | :--- | :--- |
| **TM-IMMUT-01** | Pre-Hook Mutation Block | Attempt `replaceOne`, `findOneAndReplace`, `updateMany`, `deleteOne` on `AuditLogModel`. | Mongoose pre-hook rejects each call with `ForbiddenException` / Error. |
| **TM-IMMUT-02** | Document Instance `.save()` Block | Load existing `AuditLog` document, modify field, and call `.save()`. | Pre-save hook detects `!this.isNew` and throws `ForbiddenException`. |
| **TM-IMMUT-03** | Repository `bulkWrite` Block | Call `AuditLogRepo.bulkWrite([ ... ])`. | Overridden repo method throws `ForbiddenException`. |
| **TM-IMMUT-04** | Repository `replaceOne` Block | Call `AuditLogRepo.replaceOne({ ... }, { ... })`. | Overridden repo method throws `ForbiddenException`. |

### Group F: Transaction Guarantees & Pre-flight Idempotency
| ID | Scenario Name | Test Steps | Expected Outcome |
| :--- | :--- | :--- | :--- |
| **TM-TXN-01** | Pre-flight Deduplication in Session | Call `AuditService.logAction` with existing `idempotencyKey` and active `ClientSession`. | Returns existing record without attempting duplicate insert, avoiding WiredTiger session abort. |
| **TM-TXN-02** | Session Propagation to Repo | Call `AuditService.logAction` with `{ session }`. | `session` is passed directly to `auditLogRepo.getOne` and `auditLogRepo.create`. |

### Group G: Redaction & Regression Safety
| ID | Scenario Name | Test Steps | Expected Outcome |
| :--- | :--- | :--- | :--- |
| **TM-REGR-01** | Deep Credential & Token Redaction | Pass payloads containing `password`, `refreshToken`, `rawOtp`, `authorization` header to sanitization. | Values are replaced with `[REDACTED]`; no plaintext credentials stored in audit log. |
| **TM-REGR-02** | Query Pagination & Scoping | Execute `AuditService.getAuditLogs` with pagination and tenant scope parameters. | Query enforces max limit (100), applies tenant boundary, and prevents unbounded scans. |
