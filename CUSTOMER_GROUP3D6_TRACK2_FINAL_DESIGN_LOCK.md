# PHASE 5 — CUSTOMER GROUP 3D-6 AUDIT LOG
# TRACK 2: FINAL ARCHITECTURAL DESIGN LOCK & APPROVAL GATE (STAGE B)

**Sub-Phase:** Track 2 — Tenant Membership Freshness  
**Execution Stage:** STAGE B — FINAL ARCHITECTURAL DESIGN LOCK  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Review & Sign-Off:** Agent 1 (Principal Security Architect) & Agent 9 (Independent Security Reviewer)

---

## 1. Executive Summary & Approval Status

This document establishes the definitive, binding technical specifications for resolving all 25 findings verified in Stage A. Following independent review by Agent 1 and Agent 9, **all architectural decisions are locked and approved**. No ambiguous business policies or unverified workflows remain.

### Formal Approval Gate Verdict:
**`STAGE_B_DESIGN_LOCK_APPROVED`**  
Authorization to proceed to Stage C (Controlled Production Remediation) is **GRANTED**.

---

## 2. Definitive Technical Specifications

### 2.1 Symmetric Tenant Claim Validation (Section 5.1)
The MongoDB `User` document is the single authoritative source of truth for the active tenant binding (`user.sellingEntityId`). `AuthenticationGuard` must evaluate tenant claims using an explicit symmetric truth table.

#### Normalization Rules
1. Both `decoded.sellingEntityId` and `dbUser.sellingEntityId` must be normalized via a deterministic helper:
   ```typescript
   export function normalizeTenantClaim(val: any): string | null {
     if (val === null || val === undefined) return null;
     if (typeof val === 'string') {
       const trimmed = val.trim();
       if (trimmed === '' || trimmed === 'null' || trimmed === 'undefined') return null;
       if (Types.ObjectId.isValid(trimmed)) return new Types.ObjectId(trimmed).toString();
       throw new UnauthorizedException('Authentication token contains malformed tenant identifier');
     }
     if (val instanceof Types.ObjectId) return val.toString();
     if (typeof val === 'object' && val._id && Types.ObjectId.isValid(val._id)) {
       return new Types.ObjectId(val._id).toString();
     }
     throw new UnauthorizedException('Authentication token contains invalid tenant claim type');
   }
   ```
2. **Symmetric Comparison Truth Table:**

| JWT `sellingEntityId` | DB `sellingEntityId` | Expected Result | Technical Enforcement Action |
| :---: | :---: | :---: | :--- |
| `null` | `null` | **MATCH** | Allow (Regular Customer / Sovereign Admin). |
| `undefined` | `null` | **MATCH** | Normalized to `null` → Match. |
| `E1` | `E1` | **MATCH** | Allow (Active verified merchant of E1). |
| `E1` | `null` | **REJECT** | `UnauthorizedException('Tenant membership is stale or revoked: user no longer associated with entity')`. |
| `null` | `E1` | **REJECT** | `UnauthorizedException('Tenant membership claim is missing: token must be refreshed')`. |
| `E1` | `E2` | **REJECT** | `UnauthorizedException('Tenant membership is stale: user transferred to different entity')`. |
| `E2` | `E1` | **REJECT** | `UnauthorizedException('Tenant membership mismatch: token claims foreign entity')`. |

3. **Zero Truthiness Skipping:**
   Comparison MUST NOT be skipped if `decoded.sellingEntityId` is falsy. If `dbUser.sellingEntityId` is non-null, the token MUST claim that exact entity.

---

### 2.2 Role Freshness & Sovereign Admin Invariants (Section 5.2)
1. **Canonical System Roles:**
   - `CUSTOMER` (`'customer'`)
   - `SELLER` (`'seller'`)
   - `COMPANY_ADMIN` (`'company_admin'`)
   - `ADMIN` (`'admin'`) — Platform Sovereign Administrator.
   - `SUPER_ADMIN` (`'super_admin'`) — Canonical alias for `ADMIN`.
2. **Role Normalization & Comparison:**
   - Both `decoded.role` and `dbUser.role` are trimmed and lowercased.
   - Admin alias mapping: `'super_admin'` and `'superadmin'` normalize to `'admin'`.
   - **Cross-Check Invariant:**
     ```typescript
     const normJwtRole = normalizeRole(decoded.role);
     const normDbRole = normalizeRole(dbUser.role);
     if (normJwtRole !== normDbRole) {
       throw new UnauthorizedException('User role has changed. Please authenticate again.');
     }
     ```
3. **Sovereign Admin Preservation:**
   - A verified `ADMIN` has `dbUser.sellingEntityId: null`.
   - An `ADMIN` token must have `sellingEntityId: null`.
   - In `PermissionsGuard`, sovereign admins retain platform-wide authorization and are exempt from merchant entity checks, but cannot forge seller tenant claims.

---

### 2.3 Permission Freshness (Section 5.3)
1. **Decision:** We implement **Approach B combined with Approach A**:
   - `tokenVersion` increments on permission mutations (`PermissionsService.updateUserPermissions`), revoking cached tokens.
   - For protected endpoints, `PermissionsGuard` evaluates permissions against the normalized permissions attached to the verified context, checking role defaults and authoritative database permissions if missing.
   - A demoted user's token is immediately rejected at `AuthenticationGuard` before reaching `PermissionsGuard`.

---

### 2.4 Atomic Membership Fan-Out (Section 5.4)
1. **Direct Database Update Filter:**
   To eliminate race conditions where a user attaches to an entity during a status change, the update is executed directly in MongoDB:
   ```typescript
   const userUpdateFilter = {
     $or: [
       { _id: entity.primaryOwnerId },
       { sellingEntityId: entityId },
     ],
   };
   const updateResult = await this.userRepo.updateMany(
     userUpdateFilter,
     { $inc: { tokenVersion: 1 } },
     options,
   );
   ```
2. **Count & Execution Verification:**
   - The query verifies that at least 1 record (`entity.primaryOwnerId`) was matched and modified.
   - If `updateResult.matchedCount < 1`, the transaction aborts and rolls back.
3. **Transaction Session Propagation:**
   `options` containing the active `ClientSession` is passed through all operations: `sellingEntityRepo`, `userRepo`, `brandRepo`, `couponRepo`, and `auditLogRepo`.
4. **Post-Commit Synchronization:**
   Outside the transaction, all affected user IDs are queried or collected, and `syncTokenVersionToCache` is invoked for each. Redis write failures are non-blocking because MongoDB has already committed the new `tokenVersion`.

---

### 2.5 MongoDB and Redis Authority (Section 5.5)
1. **Authority Matrix:**

| Component | Role | Authority Status | Cache TTL | Failure Behavior |
| :--- | :--- | :---: | :---: | :--- |
| **MongoDB** | Ground Truth | **AUTHORITATIVE** | Persistent | Fails Closed (HTTP 401 if unreachable) |
| **Redis** | Performance Cache | **NON-AUTHORITATIVE ACCELERATOR** | 30 Days (Token), 300s (Entity) | Falls back to MongoDB within 150ms |

2. **Security Invariant:**
   A stale or compromised Redis cache entry CANNOT authorize a revoked session. On every request, `AuthenticationGuard` verifies `dbUser.tokenVersion` and `dbUser.sellingEntityId`. If Redis is missing or desynchronized, `AuthenticationGuard` repairs Redis with the authoritative MongoDB data.

---

### 2.6 Entity Status Freshness (Section 5.6)
1. Canonical statuses: `PENDING_APPROVAL`, `APPROVED`, `SUSPENDED`, `REJECTED`.
2. Legacy aliases: `ACTIVE` -> `APPROVED`, `DEACTIVATED` -> `SUSPENDED`.
3. `ApprovedEntityGuard` cross-checks:
   - If JWT carries `SUSPENDED` or `REJECTED`, reject immediately with 403 Forbidden.
   - On entity status update, `entity:status:${entityId}` is deleted from cache (`DEL`).
   - If cache lookup fails or is missing, query MongoDB directly.

---

### 2.7 Concurrency & Race Conditions (Sections 5.7 & 5.8)
1. **Login Race:**
   - In `AuthService.login`, user and entity are read authoritatively.
   - If an entity suspension commits concurrently:
     - If login reads post-suspension: Token is signed with `entityStatus: SUSPENDED` and scoped onboarding permissions only.
     - If login reads pre-suspension: The suspension transaction increments `User.tokenVersion`. The newly minted login token (with old `tokenVersion`) is rejected on its very first API call with 401 Unauthorized.
2. **Refresh Race:**
   - `AuthService.refreshTokens` performs conditional atomic exchange:
     `{ _id: session._id, isRevoked: false, activeTokenHash: incomingTokenHash }`.
   - `incomingTokenVersion === dbTokenVersion` is verified before issuing tokens.
   - Any concurrent invalidation fails the version check or invalidates the minted token immediately.

---

### 2.8 KYC Business Policy Clarification (Section 5.9)
1. **Single Document Rejection vs Entity Rejection:**
   - Rejecting an individual KYC document (`reviewDocument` action `REJECT`) requests resubmission from the merchant and sets `document.status = REJECTED`.
   - It does **NOT** automatically reject the entity. The entity remains in `PENDING_APPROVAL` to allow document re-upload.
   - Entity-level rejection is an explicit administrative action triggered via `SellingEntityService.updateStatus(entityId, { status: REJECTED })`.
   - This verified business rule is preserved without ambiguity.

---

### 2.9 Ownership Transfer Workflow Classification (Section 5.10)
1. **Status:** Confirmed **NON-EXISTENT in current codebase**.
2. **Policy:** Stage C will **NOT** invent a hypothetical HTTP endpoint or unrequested service method.
3. **Proposed Future Design:** When authorized by the product owner in a future phase, ownership transfer must execute an atomic transaction updating `primaryOwnerId`, swapping user roles, and incrementing `tokenVersion` for both parties.

---

### 2.10 Performance Acceptance Criteria (Section 5.11)
Instead of speculative numbers, Stage E will benchmark:
- `AuthenticationGuard` evaluation latency (p50, p95, p99).
- Database execution duration for `updateMany` fan-out with 1, 10, 100, and 1,000 members.
- Comparison of baseline vs remediated request latencies under load.

---

## 3. Exact Production Files In Scope for Stage C

1. `first-app/src/common/guards/authentication.guard.ts` (Symmetric claim verification, role validation, normalized error handling).
2. `first-app/src/modules/selling-entity/selling-entity.service.ts` (Direct fan-out filter, modified count assertion, registration session invalidation).
3. `first-app/src/modules/admin/services/admin-seller.service.ts` (Unification with transactional execution).
4. `first-app/src/modules/auth/auth.service.ts` (Registration and refresh token race safeguards).

All remaining files remain preserved. Proceeding to Stage C.
