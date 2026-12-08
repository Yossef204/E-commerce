# PHASE 5 — CUSTOMER GROUP 3D-6 AUDIT LOG
# TRACK 2: TENANT MEMBERSHIP MUTATION MATRIX

**Sub-Phase:** Track 2 — Tenant Membership Freshness Audit & Design Lock  
**Execution Mode:** STRICT READ-ONLY AUDIT — ZERO CODE EDITS  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Purpose:** Comprehensive inventory of all codebase execution paths that mutate tenant membership, entity status, ownership, or user roles.

---

## 1. Executive Summary

This matrix catalogs all operations in the platform that alter the binding between a `User` and a `SellingEntity`, transition a `SellingEntity`'s operational status, change `primaryOwnerId`, or modify user roles. Each path is audited for its transactional guarantees, token invalidation behavior, and fan-out capability.

---

## 2. Exhaustive Membership & Entity Mutation Inventory

| ID | Component & Method | Endpoint / Trigger | Modified Fields | In Transaction? | Token Version Incremented? | Redis Synced? | Fan-Out Scope | Security Verdict |
| :--- | :--- | :--- | :--- | :---: | :---: | :---: | :--- | :--- |
| **MUT-01** | `SellingEntityService.updateStatus` | `PATCH /selling-entities/:id/status` | `SellingEntity.status`, `rejectionReason`, `suspensionReason`, `User.status` | **YES** (`runSafeTransaction` or joined) | **YES** (Inside session via `updateMany`) | **YES** (Post-commit loop) | **FULL FAN-OUT** (`primaryOwnerId` + all `User.sellingEntityId`) | **SECURE** for status changes |
| **MUT-02** | `AdminSellerService.updateEntityStatus` | Programmatic Admin Service | `SellingEntity.status`, `rejectionReason` | **NO** (Individual non-transactional calls) | **YES** (Sequential `updateOne`) | **YES** (Sequential `syncTokenVersionToCache`) | **MANUAL FAN-OUT** (`primaryOwnerId` + all `User.sellingEntityId`) | **NEEDS UNIFICATION** (Should route through `SellingEntityService.updateStatus`) |
| **MUT-03** | `SellingEntityService.registerCompany` | `POST /selling-entities/company` | `User.role`, `User.sellingEntityId` | **YES** (`runSafeTransaction`) | **NO** | **NO** | **SINGLE USER** (`ownerId`) | **STALE PRE-SESSION CLAIM** (User's prior customer session lacks entity claim) |
| **MUT-04** | `SellingEntityService.registerIndependentSeller` | `POST /selling-entities/independent-seller` | `User.role`, `User.sellingEntityId` | **YES** (`runSafeTransaction`) | **NO** | **NO** | **SINGLE USER** (`ownerId`) | **STALE PRE-SESSION CLAIM** (User's prior customer session lacks entity claim) |
| **MUT-05** | `AuthService.registerSeller` | `POST /auth/register-seller` | `User` (New), `SellingEntity` (New) | **YES** (`runSafeTransaction`) | **N/A** (Starts at default 1) | **YES** (On subsequent login) | **SINGLE USER** | **SECURE** (New user created fresh) |
| **MUT-06** | `VerificationDocumentService.reconcileEntityVerification` | Admin approves KYC doc | `SellingEntity.status` -> `APPROVED` | **YES** (Joins doc review transaction) | **YES** (Delegates to `applyKycVerificationApproval`) | **YES** (Post-commit) | **FULL FAN-OUT** (`primaryOwnerId` + all `User.sellingEntityId`) | **SECURE** |
| **MUT-07** | `VerificationDocumentService.reviewDocument` (REJECT) | `PATCH /verification-documents/:id/review` (REJECT) | `VerificationDocument.status` -> `REJECTED` | **YES** (`runSafeTransaction`) | **NO** | **NO** | **NONE** | **GAP IDENTIFIED**: Document is rejected, but entity remains `PENDING_APPROVAL` with no token revocation. |
| **MUT-08** | Member Detachment / Removal | Admin/Owner unlinks seller (Admin/Direct DB) | `User.sellingEntityId = null` | **NO ENDPOINT** | **NO** | **NO** | **SINGLE USER** | **CRITICAL IDOR RISK**: Detached user's JWT retains `sellingEntityId` until expiry (24h). |
| **MUT-09** | Ownership Transfer | Admin reassigns primary owner | `SellingEntity.primaryOwnerId` | **NO ENDPOINT** | **NO** | **NO** | **DUAL USERS** (Old & New Owners) | **HIGH RISK**: Former owner retains owner claims until JWT expiry. |
| **MUT-10** | `PermissionsService.updateUserPermissions` | `PUT /permissions/user/:id` | `UserPermission.permissions` | **NO** | **YES** (`invalidateTokenVersion`) | **YES** (`syncTokenVersionToCache`) | **SINGLE USER** | **SECURE** |
| **MUT-11** | `UserService.changePassword` | `POST /users/change-password` | `User.password`, `Session` | **NO** | **YES** (`$inc: { tokenVersion: 1 }`) | **YES** (`syncTokenVersionToCache`) | **SINGLE USER** | **SECURE** |
| **MUT-12** | `ProductService.createProduct` (lazy link) | `POST /products` | `User.sellingEntityId` (lazy backfill) | **NO** | **NO** | **NO** | **SINGLE USER** | **DEFECT**: Modifies DB `sellingEntityId` without token refresh or version increment. |

---

## 3. Detailed Analysis of Critical Mutation Paths

### 3.1 Path MUT-01: `SellingEntityService.updateStatus` (The Gold Standard)
Located at [selling-entity.service.ts:513-930](file:///E:/nest/first-app/src/modules/selling-entity/selling-entity.service.ts#L513-L930).
This method demonstrates the gold standard for state transitions:
1. **Fan-Out Resolution:**
   ```typescript
   // first-app/src/modules/selling-entity/selling-entity.service.ts:717-738
   const associatedUserIds: Types.ObjectId[] = [];
   if (entity.primaryOwnerId && Types.ObjectId.isValid(entity.primaryOwnerId.toString())) {
     associatedUserIds.push(new Types.ObjectId(entity.primaryOwnerId.toString()));
   }
   try {
     const users = await this.userRepo.getAll({ sellingEntityId: entityId } as any);
     for (const u of users) {
       if (u._id && Types.ObjectId.isValid(u._id.toString())) {
         const uId = new Types.ObjectId(u._id.toString());
         if (!associatedUserIds.some((id) => id.toString() === uId.toString())) {
           associatedUserIds.push(uId);
         }
       }
     }
   } catch { /* non-blocking */ }
   ```
2. **Atomic Session Invalidation:**
   Inside `runSafeTransaction` / `session`:
   ```typescript
   // first-app/src/modules/selling-entity/selling-entity.service.ts:882-888
   if (shouldIncrementTokenVersion && associatedUserIds.length > 0) {
     await this.userRepo.updateMany(
       { _id: { $in: associatedUserIds } },
       { $inc: { tokenVersion: 1 } },
       options,
     );
   }
   ```
3. **Post-Commit Side Effects:**
   Executed strictly outside the transaction after commit:
   - Invalidation of entity status cache (`DEL entity:status:${entityId}`).
   - Proactive cache synchronization of each associated user's new `tokenVersion` (`auth:token_version:${userId}`).

### 3.2 Path MUT-07: KYC Document Rejection Gap
Located at [verification-document.service.ts:500-600](file:///E:/nest/first-app/src/modules/verification-document/verification-document.service.ts#L500-L600).
- When a document review action is `REJECT` or `RESUBMISSION_REQUIRED`:
  - The document status is updated to `REJECTED`.
  - `reconcileEntityVerification` is **only invoked if `targetStatus === APPROVED`**.
  - As a result, the entity remains in `PENDING_APPROVAL`, and no user `tokenVersion` is incremented.
- **Remediation Requirement:** If an admin rejects all submitted compliance documents, the entity status should transition to `REJECTED` via `SellingEntityService.updateStatus`, triggering full fan-out token revocation.

### 3.3 Path MUT-08: Member Detachment & Unlinking
Currently, there is no formal HTTP endpoint for detaching a secondary user (staff, company admin) from a `SellingEntity`.
If an administrator or company owner removes a user:
- The user's `sellingEntityId` is cleared (`null`).
- Without an explicit call to `AuthService.invalidateUserToken(userId)`, the user's active JWT with the old `sellingEntityId` continues to pass `AuthenticationGuard`.
- Downstream endpoints trust `req.user.sellingEntityId`.
- **Remediation Requirement:** Any operation that modifies `user.sellingEntityId` MUST call `invalidateUserToken(userId)` inside the transaction. Furthermore, `AuthenticationGuard` must cross-check `jwt.sellingEntityId === dbUser.sellingEntityId`.

### 3.4 Path MUT-09: Ownership Transfer
When `SellingEntity.primaryOwnerId` changes:
- Former owner must be stripped of merchant privileges (or reassigned to secondary member).
- New owner must receive `sellingEntityId` and updated role.
- **Both users** must have `tokenVersion` incremented atomically to revoke their respective in-flight JWTs.

---

## 4. Fan-Out Scope Mapping

```mermaid
flowchart TD
    Mutation[Entity Status Mutation / Suspension / Rejection] --> ResolveAssociated[Resolve Associated Users]
    ResolveAssociated --> AddOwner["Add primaryOwnerId (User)"]
    ResolveAssociated --> AddMembers["Query UserRepo: { sellingEntityId: entityId }"]
    AddOwner --> Deduplicate[Deduplicate ObjectIds Array]
    AddMembers --> Deduplicate
    Deduplicate --> TxnWork[MongoDB Transaction]
    TxnWork --> UpdateSE[Update SellingEntity.status]
    TxnWork --> IncTokens["UserRepo.updateMany($inc: { tokenVersion: 1 })"]
    TxnWork --> Commit[Commit Transaction]
    Commit --> PostCommit[Post-Commit Hooks]
    PostCommit --> DelCache["DEL entity:status:entityId"]
    PostCommit --> SyncRedis["Loop users: SET auth:token_version:userId"]
```

This completes the Membership Mutation Matrix.
