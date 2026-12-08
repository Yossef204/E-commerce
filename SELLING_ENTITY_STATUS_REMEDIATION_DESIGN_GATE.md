# SellingEntity Status Lifecycle — Remediation Design Gate
## Independent Security, Transaction Integrity & Architecture Review
### Security Addendum: Separation of Public DTO and Trusted Internal Workflow

**Document Version:** 2.0.0 (Security Addendum Applied)  
**Date:** 2026-11-26  
**Status:** DESIGN GATE COMPLETED — READY FOR REVIEW (READ-ONLY)  
**Target Repository:** `E:\nest\first-app`  
**Execution Mode:** STRICT READ-ONLY REMEDIATION DESIGN (Zero implementation, zero source/test edits, zero database/git mutations)  
**Final Verdict:** **`DESIGN_READY`**

---

## Table of Contents
1. [Part A — Executive Verdict & Core Determinations](#part-a--executive-verdict--core-determinations)
2. [Part B — Verified Vulnerability Findings](#part-b--verified-vulnerability-findings)
3. [Part C — Complete Status Mutation Inventory](#part-c--complete-status-mutation-inventory)
4. [Part D — Critical DTO Security & Boundary Reassessment](#part-d--critical-dto-security--boundary-reassessment)
5. [Part E — Proposed Remediation Architecture & Target Signatures](#part-e--proposed-remediation-architecture--target-signatures)
6. [Part F — Trust, Actor Provenance & Self-Approval Prevention](#part-f--trust-actor-provenance--self-approval-prevention)
7. [Part G — Transaction Sequence & Boundary Specification](#part-g--transaction-sequence--boundary-specification)
8. [Part H — Target Lifecycle Flow Diagram](#part-h--target-lifecycle-flow-diagram)
9. [Part I — Failure & Recovery Matrix](#part-i--failure--recovery-matrix)
10. [Part J — Implementation Batches & Acceptance Criteria](#part-j--implementation-batches--acceptance-criteria)
11. [Part K — Mandatory Security Test Cases](#part-k--mandatory-security-test-cases)
12. [Part L — Independent Sub-Agent Evidence](#part-l--independent-sub-agent-evidence)
13. [Part M — Final Decision Gate & Sign-Off](#part-m--final-decision-gate--sign-off)

---

## Part A — Executive Verdict & Core Determinations

### **`DESIGN_READY`**

#### Formal Determination:
The architectural, transaction integrity, and security review for the `SellingEntity` and `VerificationDocument` subsystems is complete. A fundamental architectural correction has been incorporated to **strictly decouple public HTTP DTOs from internal verification and workflow metadata**.

1. **Mass Assignment Risk Neutralized:**  
   The initial design proposal to extend [update-entity-status.dto.ts](file:///E:/nest/first-app/src/modules/selling-entity/dto/update-entity-status.dto.ts) with `isVerified` and `verifiedAt` has been **completely rescinded**. Verification metadata (`isVerified`, `verifiedAt`), reviewer identity, and workflow origin are classified as **trusted internal state** and will **never be exposed or accepted via public HTTP DTOs**.
2. **Strict Public vs. Internal Boundary Established:**  
   - **Public API Boundary:** [UpdateEntityStatusDto](file:///E:/nest/first-app/src/modules/selling-entity/dto/update-entity-status.dto.ts) remains strictly limited to `status: EntityStatusEnum` and optional `reason?: string`. No client-controlled verification flags or internal flags are accepted.
   - **Trusted Internal Domain Boundary:** Internal KYC reconciliation and resubmission workflows communicate with [SellingEntityService](file:///E:/nest/first-app/src/modules/selling-entity/selling-entity.service.ts) via strongly typed internal options (`InternalStatusUpdateOptions`) and dedicated domain methods (`applyKycVerificationApproval`, `handleKycResubmission`). These parameters are inaccessible from HTTP controller request bindings.
3. **Self-Approval Bypass Completely Eliminated:**  
   The critical vulnerability in [verification-document.service.ts](file:///E:/nest/first-app/src/modules/verification-document/verification-document.service.ts#L1107-L1284) (swallowed `ForbiddenException` leading to direct repo update fallback) is eliminated by removing all catch swallows, deleting all 3 fallback direct repository updates, and introducing an upfront entity ownership check in `reviewDocument`.
4. **Transaction Atomicity Unified:**  
   Document state, entity status, verification flags, user activation, brand cascades, and audit logging are bound to a single MongoDB `ClientSession` managed via `runSafeTransaction`. Dual-layer Redis cache invalidation (`invalidateEntityCache`) and post-commit notifications occur strictly after transaction commit.
5. **No Architectural Redesign or Framework Expansion:**  
   The design operates entirely within NestJS and Mongoose idioms without introducing CQRS, external message buses, or breaking changes to existing Super Admin HTTP contracts.

**Implementation Authorization:** NOT GRANTED. All analysis and specifications remain strictly read-only.

---

## Part B — Verified Vulnerability Findings

### Finding VULN-01 (CRITICAL): Self-Approval Bypass via Verification Reconciliation Fallback Overwrite
- **Exact Location:** [src/modules/verification-document/verification-document.service.ts](file:///E:/nest/first-app/src/modules/verification-document/verification-document.service.ts), method `reconcileEntityVerification`:
  - Lines 1107–1138 (Seller reconciliation)
  - Lines 1139–1188 (Company User reconciliation)
  - Lines 1191–1283 (Company CR reconciliation)
- **Actual Source Behavior:**
  In all three branches, calls to `sellingEntityService.updateStatus` are wrapped in `try/catch` blocks:
  ```typescript
  try {
    await this.sellingEntityService.updateStatus(entity._id.toString(), {
      status: EntityStatusEnum.APPROVED,
      reason: 'All required compliance verification documents approved by admin',
    }, reviewerId);
  } catch (err: any) {
    this.logger.error(`Failed calling sellingEntityService.updateStatus during reconciliation: ${err?.message}`);
  }
  await this.sellingEntityRepo.updateOne(
    { _id: entity._id },
    { $set: { status: EntityStatusEnum.APPROVED, isVerified: true, verifiedAt: new Date() } },
  );
  ```
  `SellingEntityService.updateStatus` enforces self-approval protection at lines 530–537 and throws:
  `ForbiddenException('Administrators are forbidden from approving, rejecting, suspending, or managing their own selling entity')` when `actorObjectId.toString() === entity.primaryOwnerId.toString()`.
  However, the `catch` block catches this `ForbiddenException`, logs it, and swallows it completely. Execution immediately proceeds to `this.sellingEntityRepo.updateOne`, forcing the entity into `APPROVED` status directly in MongoDB.
- **Preconditions & Production Reachability:**
  **Reachable in Production.** An administrator who is the primary owner of a registered company reviews a KYC document submitted by a subordinate employee. Because `document.ownerId` belongs to the employee, the document-level self-review check in `reviewDocument` (line 408) passes. When document approval triggers `reconcileEntityVerification`, the self-approval exception from `SellingEntityService` is swallowed, and the administrator's personal entity is force-approved without dual-control governance.
- **Security & Integrity Impact:**
  Bypasses dual-control administrative governance. Also bypasses user status activation, brand activation, coupon cascades, and audit logging.
- **Sub-Agent Proof:** Verified by Agent 1 (`71c0f2a6-72f2-4262-891a-96e7c248163f`) and Agent 2 (`85448de7-8ee9-48f4-93b7-d19dbfdd5fe4`).

---

### Finding VULN-02 (HIGH): Fractured Non-Atomic Lifecycle in Verification Review
- **Exact Location:** [src/modules/verification-document/verification-document.service.ts](file:///E:/nest/first-app/src/modules/verification-document/verification-document.service.ts), `reviewDocument` (lines 469–487) and `reconcileEntityVerification` (lines 1081–1135).
- **Actual Source Behavior:**
  1. `reviewDocument` updates `VerificationDocument` status in MongoDB **outside any transaction session**.
  2. `reconcileEntityVerification` updates `User.sellerProfile.isVerified` in MongoDB **outside any transaction session**.
  3. `reconcileEntityVerification` calls `SellingEntityService.updateStatus` (inside an isolated transaction session).
  4. `reconcileEntityVerification` updates `SellingEntity.isVerified` via direct repo update **outside any transaction session**.
- **Impact:**
  If an unhandled failure or container termination occurs at step 4, the document is `APPROVED`, the user profile is verified, but the selling entity status or verification flags remain un-synchronized, leaving a torn state.
- **Sub-Agent Proof:** Verified by Agent 2 (`85448de7-8ee9-48f4-93b7-d19dbfdd5fe4`).

---

### Finding VULN-03 (HIGH): Silent Cache Invalidation Failure on KYC Resubmission
- **Exact Location:** [src/modules/verification-document/verification-document.service.ts](file:///E:/nest/first-app/src/modules/verification-document/verification-document.service.ts), `confirmUpload`, lines 350–358.
- **Actual Source Behavior:**
  ```typescript
  if (this.sellingEntityService) {
    try {
      await (this.sellingEntityService as any).invalidateEntityStatusCache?.(
        entity._id.toString(),
      );
    } catch {
      // non-blocking
    }
  }
  ```
  The canonical method on [SellingEntityService:87](file:///E:/nest/first-app/src/modules/selling-entity/selling-entity.service.ts#L87) is `invalidateEntityCache`. `invalidateEntityStatusCache` does not exist.
  Due to `(this.sellingEntityService as any)` and optional chaining `?.`, the call evaluates to `undefined` without executing and without throwing.
- **Preconditions & Reachability:**
  Active in production whenever a `REJECTED` merchant re-uploads required KYC documents via `POST /verification-documents/confirm-upload`.
- **Operational Impact:**
  The Redis key `entity:status:${entityId}` is **never deleted**. Because [ApprovedEntityGuard](file:///E:/nest/first-app/src/common/guards/approved-entity.guard.ts#L136-L175) caches entity status with a 300-second (5-minute) TTL, the merchant continues to be rejected with HTTP 403 for up to 5 minutes after successful KYC resubmission.
- **Sub-Agent Proof:** Verified by Agent 2 (`85448de7-8ee9-48f4-93b7-d19dbfdd5fe4`) and Agent 3 (`ca857812-6245-4382-8e45-2489609284d7`).

---

### Finding VULN-04 (MEDIUM / ARCHITECTURAL): Unreachable Shadow Service in `AdminSellerService`
- **Exact Location:** [src/modules/admin/services/admin-seller.service.ts](file:///E:/nest/first-app/src/modules/admin/services/admin-seller.service.ts), lines 87–181.
- **Actual Source Behavior:**
  `updateEntityStatus` directly calls `this.sellingEntityRepo.updateOne({ _id: entityId }, { status, ... })` without transaction sessions, without `actorId`, without self-approval checks, without state transition validation, without audit logs, and without coupon cascades.
- **Production Reachability:**
  **UNREACHABLE in production runtime.** [AdminModule](file:///E:/nest/first-app/src/modules/admin/admin.module.ts) declares zero controllers. No service, cron job, or event listener injects `AdminSellerService`. It is invoked strictly in unit test [seller-entity-lifecycle-authorization.spec.ts:669](file:///E:/nest/first-app/src/modules/selling-entity/tests/seller-entity-lifecycle-authorization.spec.ts#L669) and E2E test [seller-entity-lifecycle-authorization.e2e-spec.ts:588](file:///E:/nest/first-app/test/seller-entity-lifecycle-authorization.e2e-spec.ts#L588).
- **Sub-Agent Proof:** Verified by Agent 1 (`71c0f2a6-72f2-4262-891a-96e7c248163f`) and Agent 3 (`ca857812-6245-4382-8e45-2489609284d7`).

---

### Finding VULN-05 (MEDIUM): Missing Internal Verification Parameters in Canonical Engine
- **Exact Location:** [src/modules/selling-entity/selling-entity.service.ts](file:///E:/nest/first-app/src/modules/selling-entity/selling-entity.service.ts), method `updateStatus`, lines 741–752.
- **Actual Source Behavior:**
  `SellingEntity.schema` defines `isVerified: boolean` and `verifiedAt: Date | null` ([selling-entity.schema.ts#L73-L77](file:///E:/nest/first-app/src/models/selling-entity/selling-entity.schema.ts#L73-L77)). However, `SellingEntityService.updateStatus` does not accept or set these properties internally.
- **Impact:**
  This architectural omission was the root cause that led developers to write secondary, raw `sellingEntityRepo.updateOne` queries in `VerificationDocumentService`.
- **Correction:**
  These parameters must be accepted **exclusively through trusted internal options**, never through public DTOs.

---

## Part C — Complete Status Mutation Inventory

An exhaustive codebase scan identified **12 write locations** across `E:\nest\first-app\src`:

| # | Location | Method / Invocation | Mutation Type | Production Reachable | Canonical Service Used | Risk / Architectural Assessment |
|---|---|---|---|:---:|:---:|---|
| **1** | [auth.service.ts:454](file:///E:/nest/first-app/src/modules/auth/auth.service.ts#L454) | `sellingEntityRepo.create` | Initial creation (`PENDING_APPROVAL`) | **YES** | N/A (Factory) | **None**: Legitimate registration bootstrap. |
| **2** | [selling-entity.service.ts:280](file:///E:/nest/first-app/src/modules/selling-entity/selling-entity.service.ts#L280) | `sellingEntityRepo.create` | Initial creation (`PENDING_APPROVAL`) | **YES** | N/A (Factory) | **None**: Legitimate company registration. |
| **3** | [selling-entity.service.ts:460](file:///E:/nest/first-app/src/modules/selling-entity/selling-entity.service.ts#L460) | `sellingEntityRepo.create` | Initial creation (`PENDING_APPROVAL`) | **YES** | N/A (Factory) | **None**: Legitimate independent seller registration. |
| **4** | [selling-entity.service.ts:741](file:///E:/nest/first-app/src/modules/selling-entity/selling-entity.service.ts#L741) | `sellingEntityRepo.updateOne` | Legitimate transition (`APPROVED`, `SUSPENDED`, `REJECTED`) | **YES** | **YES** | **Canonical Path**: Transactional, audited, optimistic locking, token revocation, brand/coupon cascading, dual-layer cache eviction. |
| **5** | [admin-seller.service.ts:131](file:///E:/nest/first-app/src/modules/admin/services/admin-seller.service.ts#L131) | `sellingEntityRepo.updateOne` | Direct status mutation (`APPROVED`, `REJECTED`, `DEACTIVATED`) | **NO** (Tests only) | **NO** | **Bypass Path 1**: Non-transactional, no audit log, no self-action check, sets non-canonical `DEACTIVATED`. |
| **6** | [verification-document.service.ts:322](file:///E:/nest/first-app/src/modules/verification-document/verification-document.service.ts#L322) | `sellingEntityRepo.updateOne` | Direct status mutation (`REJECTED -> PENDING_APPROVAL`) | **YES** | **NO** | **Bypass Path 2**: Direct DB write bypassing canonical service. Typo at line 352 breaks Redis cache eviction. |
| **7** | [verification-document.service.ts:1126](file:///E:/nest/first-app/src/modules/verification-document/verification-document.service.ts#L1126) | `sellingEntityRepo.updateOne` | Direct status mutation (`APPROVED`, `isVerified: true`) | **YES** | **NO** | **Bypass Path 3 (Critical)**: Swallows `ForbiddenException` from `updateStatus` and forces approval on self-review. |
| **8** | [verification-document.service.ts:1170](file:///E:/nest/first-app/src/modules/verification-document/verification-document.service.ts#L1170) | `sellingEntityRepo.updateOne` | Direct status mutation (`APPROVED`, `isVerified: true`) | **YES** | **NO** | **Bypass Path 3 (Critical)**: Swallows exceptions and forces company approval via employee document review. |
| **9** | [verification-document.service.ts:1262](file:///E:/nest/first-app/src/modules/verification-document/verification-document.service.ts#L1262) | `sellingEntityRepo.updateOne` | Direct status mutation (`APPROVED`, `isVerified: true`) | **YES** | **NO** | **Bypass Path 3 (Critical)**: Swallows exceptions and forces company approval via CR document review. |
| **10** | [seed-and-test.ts:105](file:///E:/nest/first-app/src/scripts/seed-and-test.ts#L105) | `sellingEntityRepo.create` | Dev/seed mutation (`APPROVED`) | **NO** (Dev script) | **NO** | **Low**: Standalone testing script. |
| **11** | [seed-pending-brand.ts:72](file:///E:/nest/first-app/src/scripts/seed-pending-brand.ts#L72) | `sellingEntityRepo.updateOne` | Dev/seed mutation (`PENDING_APPROVAL`) | **NO** (Dev script) | **NO** | **Low**: Standalone testing script. |
| **12** | [seed-pending-brand.ts:88](file:///E:/nest/first-app/src/scripts/seed-pending-brand.ts#L88) | `sellingEntityRepo.create` | Dev/seed mutation (`PENDING_APPROVAL`) | **NO** (Dev script) | **NO** | **Low**: Standalone testing script. |

---

## Part D — Critical DTO Security & Boundary Reassessment

### 1. Mass Assignment & Privilege Escalation Risk Analysis
- **Controller Inspection:**  
  [SellingEntityController](file:///E:/nest/first-app/src/modules/selling-entity/selling-entity.controller.ts#L104-L123) exposes `PATCH /selling-entities/:id/status`, protected by `@permissions(Permission.PLATFORM_SUPER_ADMIN)`:
  ```typescript
  @Patch(':id/status')
  async updateStatus(
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() updateStatusDto: UpdateEntityStatusDto,
    @Req() req: any,
  ) {
    const actorId = req.user?.sub || req.user?.id || req.user?._id;
    const clientIp = req.ip || ...;
    return this.sellingEntityService.updateStatus(id, updateStatusDto, actorId, clientIp);
  }
  ```
- **Consequences of Adding `isVerified` / `verifiedAt` to `UpdateEntityStatusDto`:**
  1. **Privilege Escalation & Bypass of KYC Verification:** An administrative caller could pass `{ status: 'APPROVED', isVerified: true }` in the HTTP body, directly granting verified merchant status without the merchant ever uploading National ID or Commercial Register documents.
  2. **Violates Separation of Concerns:** Public administrative status management (approving, suspending, or rejecting a merchant account) is distinct from compliance verification (verifying authenticated identity documents).
  3. **Future Mass-Assignment Risk:** If a merchant or tenant endpoint reuses `UpdateEntityStatusDto` or partial variants in future iterations, exposing verification flags in the DTO creates high-risk attack surfaces.
- **Conclusion:**  
  `UpdateEntityStatusDto` must remain strictly limited to public administrative parameters (`status` and `reason`). Internal compliance flags (`isVerified`, `verifiedAt`), reviewer identity, and workflow context must be **completely excluded from all public DTOs**.

---

## Part E — Proposed Remediation Architecture & Target Signatures

### 1. Immutable Public DTO Contract
[src/modules/selling-entity/dto/update-entity-status.dto.ts](file:///E:/nest/first-app/src/modules/selling-entity/dto/update-entity-status.dto.ts) remains 100% focused on administrative intent:
```typescript
export class UpdateEntityStatusDto {
  @ApiProperty({ enum: EntityStatusEnum, description: 'Status of the selling entity' })
  @IsEnum(EntityStatusEnum, { message: 'حالة الكيان غير صالحة' })
  @IsNotEmpty({ message: 'حالة الكيان مطلوبة' })
  status: EntityStatusEnum;

  @ApiPropertyOptional({ description: 'سبب تغيير الحالة' })
  @IsOptional()
  @Transform(({ value, obj }) => {
    const raw = value || obj?.rejectionReason || obj?.suspensionReason || obj?.reactivationReason;
    return typeof raw === 'string' ? raw.trim() : raw;
  })
  @IsString({ message: 'السبب يجب أن يكون نصاً' })
  @MinLength(5, { message: 'يجب كتابة توضيح أو سبب لا يقل عن 5 أحرف' })
  reason?: string;

  // Legacy aliases strictly maintained for backward compatibility:
  @IsOptional() @IsString() rejectionReason?: string;
  @IsOptional() @IsString() suspensionReason?: string;
  @IsOptional() @IsString() reactivationReason?: string;
}
```
*(Notice: Zero verification metadata properties exist on this class).*

---

### 2. Trusted Internal Options Interface
Defined internally within `selling-entity.service.ts` (or `selling-entity.interfaces.ts`), strictly inaccessible to controller parameter binders:
```typescript
export type SellingEntityWorkflowOrigin = 
  | 'ADMIN_MANUAL'        // Default: Public administrative endpoint via SellingEntityController
  | 'KYC_VERIFICATION'   // Trusted: Automated reconciliation via VerificationDocumentService
  | 'KYC_RESUBMISSION';  // Trusted: Document re-upload via VerificationDocumentService.confirmUpload

export interface InternalStatusUpdateOptions {
  /**
   * Trusted verification metadata set exclusively by internal KYC reconciliation.
   * Strictly forbidden in public HTTP DTOs.
   */
  isVerified?: boolean;
  verifiedAt?: Date;

  /**
   * Source workflow triggering status transition.
   */
  workflowOrigin?: SellingEntityWorkflowOrigin;

  /**
   * Active MongoDB ClientSession to participate in an ongoing atomic transaction.
   */
  session?: ClientSession;
}
```

---

### 3. Canonical Service Method Signatures in `SellingEntityService`

#### 3.1 Core Unified Engine: `updateStatus`
```typescript
async updateStatus(
  entityIdStr: string,
  updateStatusDto: UpdateEntityStatusDto,
  actorId?: string | Types.ObjectId,
  clientIp?: string,
  internalOptions?: InternalStatusUpdateOptions,
): Promise<SellingEntityStatusResult>
```
- When called from `SellingEntityController.updateStatus`, `internalOptions` is omitted (defaults to `workflowOrigin: 'ADMIN_MANUAL'`).
- In `ADMIN_MANUAL` mode:
  - If incoming transition is `REJECTED -> PENDING_APPROVAL`, it is **REJECTED** with:  
    `BadRequestException('لا يمكن تغيير حالة المتجر المرفوض مباشرة؛ يجب إعادة رفع وثائق التحقق (KYC)')`.
  - Verification metadata (`isVerified`, `verifiedAt`) is **NEVER** modified.
  - Self-approval check is strictly enforced (`actorId !== entity.primaryOwnerId`).

#### 3.2 Dedicated Internal Workflow Method: `applyKycVerificationApproval`
Invoked exclusively by `VerificationDocumentService.reconcileEntityVerification`:
```typescript
/**
 * Internal-only workflow method for automated KYC reconciliation.
 * Invoked exclusively by VerificationDocumentService within a trusted context.
 * Guarantees atomic verification metadata update, self-approval enforcement,
 * and transaction joining.
 */
async applyKycVerificationApproval(
  entityIdStr: string,
  reviewerId: string | Types.ObjectId,
  verificationMetadata: {
    isVerified: true;
    verifiedAt: Date;
    reason?: string;
  },
  session?: ClientSession,
): Promise<SellingEntityStatusResult> {
  return this.updateStatus(
    entityIdStr,
    {
      status: EntityStatusEnum.APPROVED,
      reason: verificationMetadata.reason || 'All required compliance verification documents approved by admin',
    },
    reviewerId,
    undefined, // clientIp
    {
      isVerified: true,
      verifiedAt: verificationMetadata.verifiedAt,
      workflowOrigin: 'KYC_VERIFICATION',
      session,
    },
  );
}
```

#### 3.3 Dedicated Internal Workflow Method: `handleKycResubmission`
Invoked exclusively by `VerificationDocumentService.confirmUpload`:
```typescript
/**
 * Internal-only workflow method for merchant KYC document resubmission.
 * Invoked exclusively by VerificationDocumentService.confirmUpload within a trusted context.
 * Transitions REJECTED -> PENDING_APPROVAL without triggering self-action blocking
 * and without revoking merchant JWT tokenVersion.
 */
async handleKycResubmission(
  entityIdStr: string,
  merchantUserId: string | Types.ObjectId,
  session?: ClientSession,
): Promise<SellingEntityStatusResult> {
  return this.updateStatus(
    entityIdStr,
    {
      status: EntityStatusEnum.PENDING_APPROVAL,
      reason: 'All required compliance verification documents resubmitted by merchant',
    },
    merchantUserId,
    undefined, // clientIp
    {
      workflowOrigin: 'KYC_RESUBMISSION',
      session,
    },
  );
}
```

---

## Part F — Trust, Actor Provenance & Self-Approval Prevention

### 1. Provenance Hierarchy
```
┌────────────────────────────────────────────────────────────────────────┐
│ 1. Public HTTP Request: PATCH /selling-entities/:id/status              │
│    - Authenticated by: AuthenticationGuard (Passport JWT)              │
│    - Actor ID: req.user.id (Cryptographically authenticated)           │
│    - Permission: Permission.PLATFORM_SUPER_ADMIN                       │
│    - Payload: UpdateEntityStatusDto { status, reason }                 │
│    - internalOptions: undefined -> workflowOrigin: 'ADMIN_MANUAL'      │
├────────────────────────────────────────────────────────────────────────┤
│ 2. KYC Compliance Review: PATCH /verification-documents/:id/review      │
│    - Authenticated by: AuthenticationGuard (Passport JWT)              │
│    - Reviewer ID: req.user.id (Cryptographically authenticated)        │
│    - Permission: PermissionEnum.VERIFICATION_DOCUMENT_REVIEW          │
│    - Upfront Guard: Reviewer CANNOT own document OR owning entity      │
│    - Reconciliation: applyKycVerificationApproval                      │
│    - internalOptions: { isVerified: true, origin: 'KYC_VERIFICATION' } │
├────────────────────────────────────────────────────────────────────────┤
│ 3. KYC Document Resubmission: POST /verification-documents/confirm-upload │
│    - Authenticated by: AuthenticationGuard (Passport JWT)              │
│    - Merchant User ID: req.user.id (Cryptographically authenticated)   │
│    - Transition: handleKycResubmission                                 │
│    - internalOptions: { origin: 'KYC_RESUBMISSION' }                   │
│    - Self-action: Permitted exclusively for merchant resubmission      │
│    - TokenVersion: Preserved (merchant stays logged in)                │
└────────────────────────────────────────────────────────────────────────┘
```

### 2. Multi-Layered Self-Approval Enforcement
1. **Layer 1 (Document Level Guard):**  
   In `VerificationDocumentService.reviewDocument` (lines 407–432), an upfront check resolves the entity associated with the document. If `reviewerId.toString() === entity.primaryOwnerId.toString()`, the request is immediately rejected with:  
   `ForbiddenException('Self-review forbidden: Reviewers are forbidden from reviewing or approving verification documents for their own selling entity')`.
2. **Layer 2 (State Engine Canonical Guard):**  
   In `SellingEntityService.updateStatus` (lines 530–537):
   ```typescript
   const isKycResubmission = internalOptions?.workflowOrigin === 'KYC_RESUBMISSION';
   if (!isKycResubmission && entity.primaryOwnerId && actorObjectId.toString() === entity.primaryOwnerId.toString()) {
     throw new ForbiddenException(
       'Administrators are forbidden from approving, rejecting, suspending, or managing their own selling entity',
     );
   }
   ```
3. **Layer 3 (Zero Swallowing & Zero Fallback Updates):**  
   All `try/catch` blocks in `VerificationDocumentService.reconcileEntityVerification` (lines 1120, 1164, 1256) are **deleted**.  
   All fallback direct repository updates (lines 1126–1135, 1170–1179, 1262–1271) are **deleted**.  
   Any `ForbiddenException` immediately halts execution, aborts the active MongoDB session, and bubbles directly to NestJS exception filters to return HTTP 403.

---

## Part G — Transaction Sequence & Boundary Specification

### 1. MongoDB ClientSession Scope vs. Post-Commit Boundaries
Every state-altering flow must strictly distinguish between **atomic writes inside MongoDB ClientSession** and **non-blocking post-commit side effects**:

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│ INSIDE MONGODB CLIENTSESSION (ATOMIC — ALL COMMIT OR ALL ABORT)                       │
│                                                                                        │
│ 1. VerificationDocument.updateOne({ _id }, { status, reviewedBy, reviewedAt })         │
│ 2. SellingEntity.updateOne({ _id, status: currentStatus }, {                           │
│      status: APPROVED,                                                                 │
│      isVerified: true,                                                                 │
│      verifiedAt: now,                                                                  │
│      rejectionReason: null,                                                            │
│      suspensionReason: null                                                            │
│    }) [Optimistic Lock: returns ConflictException if modified concurrently]            │
│ 3. User.updateOne({ _id: primaryOwnerId }, { status: AccountStatusEnum.ACTIVE })       │
│ 4. Brand.updateMany({ sellingEntityId }, { isActive: true })                           │
│ 5. AuditLog.create([DocumentReviewAuditRecord, EntityStatusAuditRecord])                │
│ 6. User.updateMany({ _id: { $in: associatedUserIds } }, { $inc: { tokenVersion: 1 } }) │
│    [Skipped if KYC_RESUBMISSION or idempotent normalization]                           │
└────────────────────────────────────────────────────────────────────────────────────────┘
                                            │
                                 commitTransaction()
                                            │
┌────────────────────────────────────────────────────────────────────────────────────────┐
│ POST-COMMIT SIDE EFFECTS (STRICTLY OUTSIDE TRANSACTION — NON-BLOCKING & RESILIENT)      │
│                                                                                        │
│ 1. Redis Cache Eviction: await this.sellingEntityService.invalidateEntityCache(id)     │
│    - Deletes Redis key `entity:status:${id}` (fixes line 352 typo)                     │
│    - Bounded 3-retry resilience                                                        │
│ 2. Redis Token Version Sync: await syncUserTokenVersionPostCommit(userId)              │
│    - Syncs authoritative MongoDB tokenVersion into Redis fast-lookup cache             │
│ 3. Asynchronous Events / Notifications: Send confirmation email/SMS to merchant        │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

### 2. Transaction Sequence Details by Scenario

#### Scenario A: KYC Review & Reconciliation Flow (`PATCH /verification-documents/:id/review`)
1. Controller authenticates reviewer, checks `VERIFICATION_DOCUMENT_REVIEW` permission.
2. `reviewDocument` verifies reviewer is NOT the owner of the document AND NOT the `primaryOwnerId` of the entity. (Throws `403` if violated).
3. `runSafeTransaction` begins a MongoDB `ClientSession`.
4. Inside session:
   - Updates `VerificationDocument` to `APPROVED`.
   - Checks if all required documents for the entity (e.g. National ID Front/Back + CR for companies) are `APPROVED`.
   - If all required documents are approved, calls:  
     `sellingEntityService.applyKycVerificationApproval(entityId, reviewerId, { isVerified: true, verifiedAt: now }, session)`.
   - Inside the same session, `updateStatus`:
     - Verifies self-approval guard (fails if reviewer is primary owner).
     - Optimistically updates `SellingEntity`: `{ status: APPROVED, isVerified: true, verifiedAt: now }`.
     - Updates primary owner `User.status: ACTIVE`.
     - Updates all `Brand.isActive: true`.
     - Inserts both `AuditLog` records.
5. `commitTransaction` commits all changes atomically.
6. Post-commit: Invokes `invalidateEntityCache(entityId)`.

#### Scenario B: KYC Resubmission Flow (`POST /verification-documents/confirm-upload`)
1. Controller authenticates merchant.
2. `confirmUpload` begins `runSafeTransaction` session.
3. Inside session:
   - Creates or updates `VerificationDocument` with `status: PENDING_REVIEW`.
   - If entity current status is `REJECTED`:  
     Calls `sellingEntityService.handleKycResubmission(entityId, user.id, session)`.
   - Inside the same session, `updateStatus`:
     - Recognizes `workflowOrigin === 'KYC_RESUBMISSION'`.
     - Allows `actorId === entity.primaryOwnerId`.
     - Optimistically transitions `{ status: REJECTED }` -> `{ status: PENDING_APPROVAL, rejectionReason: null }`.
     - Sets `shouldIncrementTokenVersion = false` (merchant session preserved).
     - Inserts `AuditLog` for status transition.
4. `commitTransaction` commits all changes atomically.
5. Post-commit: Calls `invalidateEntityCache(entityId)` (correct method name, evicting stale Redis cache).

#### Scenario C: Administrative Manual Status Update (`PATCH /selling-entities/:id/status`)
1. Controller authenticates Super Admin via `AuthenticationGuard`.
2. Calls `sellingEntityService.updateStatus(id, updateStatusDto, actorId, clientIp)` (`internalOptions` is undefined).
3. `workflowOrigin` defaults to `'ADMIN_MANUAL'`.
4. If incoming `status === PENDING_APPROVAL` and `currentStatus === REJECTED`:  
   Immediately throws `BadRequestException` (merchants must resubmit KYC; admins cannot bypass document upload).
5. Self-approval guard ensures admin cannot update their own entity.
6. Runs in isolated `runSafeTransaction`: updates status, updates brands/coupons cascade, records audit log, increments tokenVersion.
7. Post-commit: Invalidate cache and sync token version.

---

## Part H — Target Lifecycle Flow Diagram

```mermaid
flowchart TD
    subgraph S1["1. Registration & Bootstrap"]
        A["Merchant Registration"] -->|auth.service.ts| B["SellingEntity: PENDING_APPROVAL<br/>isVerified: false"]
    end

    subgraph S2["2. Document Upload"]
        B --> C["Uploads National ID / CR"]
        C --> D["VerificationDocument: PENDING_REVIEW"]
    end

    subgraph S3["3. KYC Review & Reconciliation"]
        D -->|Admin Reviews Doc| E{"Reviewer == Entity Owner?"}
        E -->|YES| F["403 Forbidden<br/>(Transaction Aborted, Zero Writes)"]
        E -->|NO| G["All Required Docs Approved?"]
        G -->|NO| H["Entity remains PENDING_APPROVAL"]
        G -->|YES| I["applyKycVerificationApproval(session)<br/>Atomic Tx: status=APPROVED, isVerified=true<br/>User=ACTIVE, Brands=ACTIVE, AuditLogs"]
        I --> J["Post-Commit: invalidateEntityCache()"]
    end

    subgraph S4["4. Rejection & Resubmission"]
        D -->|Compliance Rejection| K["SellingEntity: REJECTED<br/>Brands=INACTIVE, reason logged"]
        K --> L["Merchant Re-uploads Documents<br/>confirmUpload"]
        L --> M["handleKycResubmission(session)<br/>Atomic Tx: status=PENDING_APPROVAL<br/>tokenVersion preserved"]
        M --> N["Post-Commit: invalidateEntityCache()<br/>Redis Cache Cleared"]
        N --> D
    end

    subgraph S5["5. Public Administrative Management"]
        O["Super Admin PATCH /status"] --> P{"Origin: ADMIN_MANUAL<br/>Target == PENDING_APPROVAL & Current == REJECTED?"}
        P -->|YES| Q["400 BadRequest<br/>(Must resubmit KYC)"]
        P -->|NO| R["updateStatus(ADMIN_MANUAL)<br/>Atomic Tx: status updated<br/>isVerified UNTOUCHED"]
    end
```

---

## Part I — Failure & Recovery Matrix

| Failure Event / Scenario | Detection Point | Handling Action | Rollback Scope | Security & Integrity Guarantee |
|---|---|---|---|---|
| **Public DTO Mass Assignment** | NestJS ValidationPipe & Service | Stripped by whitelist pipe; ignored by service | N/A (Request filtered) | `isVerified` cannot be set by HTTP clients. |
| **Untrusted `REJECTED -> PENDING`** | Service (Step 3) | Throws `400 BadRequestException` | Aborts before DB writes | Enforces mandatory KYC resubmission workflow. |
| **Self-Approval in Document Review** | `reviewDocument` (Early Guard) | Throws `403 ForbiddenException` | Aborts before DB writes | Dual-control administrative governance. |
| **Self-Approval in Reconciliation** | `updateStatus` (Canonical Guard) | Throws `403 ForbiddenException` | Full ClientSession abort | Prevents employee document approval bypass. |
| **Concurrent Status Modification** | Optimistic Lock (`status: current`) | Throws `409 ConflictException` | Full ClientSession abort | Prevents lost updates and race conditions. |
| **Brand Cascade Failure** | Mongoose `updateMany` | Throws `MongoError` | Full ClientSession abort | Eliminates torn status between entity and brands. |
| **Coupon Cascade Failure** | Mongoose `updateMany` | Throws `MongoError` | Full ClientSession abort | Prevents active coupons on suspended entities. |
| **AuditLog Failure** | Mongoose `create` | Throws `MongoError` | Full ClientSession abort | Guarantees non-repudiation of compliance actions. |
| **Redis Cache Eviction Failure** | Post-Commit catch block | Non-blocking retry (3 attempts) | None (Post-commit) | Invalidation key queued; AuthGuard uses MongoDB. |

---

## Part J — Implementation Batches & Acceptance Criteria

```
┌────────────────────────────────────────────────────────────────────────┐
│ BATCH 1: Canonical State Engine & Internal Workflow Contract           │
│ Scope: SellingEntityService, SellingEntity Interfaces                  │
│ - Retain UpdateEntityStatusDto strictly public (zero verification fields)│
│ - Introduce InternalStatusUpdateOptions with session and workflowOrigin│
│ - Add applyKycVerificationApproval and handleKycResubmission methods   │
│ - Enforce self-approval guard; block untrusted REJECTED->PENDING_APP    │
│ - Preserve tokenVersion on KYC_RESUBMISSION                            │
├────────────────────────────────────────────────────────────────────────┤
│ BATCH 2: VerificationDocumentService Delegation & Cache Eviction Fix   │
│ Scope: VerificationDocumentService                                     │
│ - Add early entity ownership self-review guard in reviewDocument       │
│ - Delete 3 direct repo fallback updates in reconcileEntityVerification │
│ - Remove exception swallowing; propagate ForbiddenException cleanly    │
│ - Delegate to applyKycVerificationApproval with active session         │
│ - Fix line 352 typo: await invalidateEntityCache(entityId)             │
├────────────────────────────────────────────────────────────────────────┤
│ BATCH 3: AdminSellerService Deprecation & Test Alignment               │
│ Scope: AdminSellerService, AdminModule, Unit/E2E Test Suites           │
│ - Import SellingEntityModule into AdminModule                          │
│ - Inject SellingEntityService and delegate all AdminSellerService calls│
│ - Verify 100% test pass rate across unit and E2E suites                │
└────────────────────────────────────────────────────────────────────────┘
```

### Detailed Batch 1 Acceptance Criteria:
1. **Public DTO Invariance:** [update-entity-status.dto.ts](file:///E:/nest/first-app/src/modules/selling-entity/dto/update-entity-status.dto.ts) contains zero references to `isVerified`, `verifiedAt`, or internal workflow flags.
2. **Internal Options Support:** `SellingEntityService.updateStatus` accepts `internalOptions?: InternalStatusUpdateOptions` and correctly consumes `isVerified`, `verifiedAt`, `workflowOrigin`, and `session`.
3. **Dedicated Domain Methods:** `applyKycVerificationApproval` and `handleKycResubmission` exist, are strongly typed, and route through the canonical engine.
4. **Self-Approval Protection:** Calling `updateStatus` or `applyKycVerificationApproval` where `actorId === entity.primaryOwnerId` throws `ForbiddenException(403)` (exempt only when `workflowOrigin === 'KYC_RESUBMISSION'`).
5. **Untrusted Transition Guard:** Calling `updateStatus` with `status: PENDING_APPROVAL` when current status is `REJECTED` and `workflowOrigin === 'ADMIN_MANUAL'` throws `BadRequestException(400)`.
6. **Backward Compatibility:** All existing tests in [seller-entity-lifecycle-authorization.spec.ts](file:///E:/nest/first-app/src/modules/selling-entity/tests/seller-entity-lifecycle-authorization.spec.ts) pass without regression.

---

## Part K — Mandatory Security Test Cases

The following test cases must be implemented and verified in the test suite upon authorization:

### 1. Test Suite: `SellingEntitySecurityBoundarySpec`
1. **SEC-01 (Mass Assignment Prevention):**  
   *Scenario:* A client sends `PATCH /selling-entities/:id/status` with payload:  
   `{ "status": "APPROVED", "isVerified": true, "verifiedAt": "2026-01-01T00:00:00.000Z" }`.  
   *Assertion:* Verification flags are stripped by `ValidationPipe`. The entity's `isVerified` remains `false` and `verifiedAt` remains `null`.
2. **SEC-02 (Untrusted Resubmission Block):**  
   *Scenario:* A Super Admin sends `PATCH /selling-entities/:id/status` with payload:  
   `{ "status": "PENDING_APPROVAL" }` for an entity currently in `REJECTED` status.  
   *Assertion:* Fails with HTTP 400 `BadRequestException` ("لا يمكن تغيير حالة المتجر المرفوض مباشرة؛ يجب إعادة رفع وثائق التحقق (KYC)").
3. **SEC-03 (Trusted KYC Resubmission Success):**  
   *Scenario:* Merchant re-uploads documents, triggering internal `handleKycResubmission`.  
   *Assertion:* Entity transitions `REJECTED -> PENDING_APPROVAL`, `rejectionReason` is cleared, and `User.tokenVersion` is NOT incremented.
4. **SEC-04 (Self-Approval Guard in Reconciliation):**  
   *Scenario:* Admin reviews an employee's KYC document where the admin is the primary owner of the company, triggering `applyKycVerificationApproval`.  
   *Assertion:* Throws `ForbiddenException(403)`. No fallback database write occurs. Entity status remains `PENDING_APPROVAL`.
5. **SEC-05 (Atomic Rollback on Reconciliation Failure):**  
   *Scenario:* During document review, reconciliation fails due to a self-approval violation or concurrency conflict inside `runSafeTransaction`.  
   *Assertion:* The transaction aborts. `VerificationDocument.status` remains `PENDING_REVIEW`, `SellingEntity.status` remains `PENDING_APPROVAL`, and zero audit logs are committed.
6. **SEC-06 (Redis Cache Eviction Verification):**  
   *Scenario:* `handleKycResubmission` completes successfully.  
   *Assertion:* `cacheService.del('entity:status:<id>')` is invoked with the exact canonical key.

---

## Part L — Independent Sub-Agent Evidence

| Sub-Agent Role | Execution ID | Log Location | Completion Status | Independent Generation Verified | Key Findings & Evidence |
| :--- | :---: | :--- | :---: | :---: | :--- |
| **Agent 1: Security & Authorization Flow Auditor** | `71c0f2a6-72f2-4262-891a-96e7c248163f` | `brain/71c0f2a6-72f2-4262-891a-96e7c248163f/.system_generated/logs/transcript_full.jsonl` | **COMPLETED** | **YES** | Discovered swallowed `ForbiddenException` in lines 1120, 1164, 1256 of `verification-document.service.ts`. Traced reviewer ID provenance to `req.user`. Proved `AdminSellerService` is dead code in production. |
| **Agent 2: Transaction & Data Integrity Auditor** | `85448de7-8ee9-48f4-93b7-d19dbfdd5fe4` | `brain/85448de7-8ee9-48f4-93b7-d19dbfdd5fe4/.system_generated/logs/transcript_full.jsonl` | **COMPLETED** | **YES** | Discovered missing `isVerified` in canonical `updateStatus`. Identified method typo `invalidateEntityStatusCache` in `confirmUpload:352`. Confirmed MongoDB is authoritative for `tokenVersion`. |
| **Agent 3: Architecture & Compatibility Design Reviewer** | `ca857812-6245-4382-8e45-2489609284d7` | `brain/ca857812-6245-4382-8e45-2489609284d7/.system_generated/logs/transcript_full.jsonl` | **COMPLETED** | **YES** | Mapped all 12 status write sites across backend. Designed minimal delegation model for `AdminSellerService` and `SellingEntityService.updateStatus` verification metadata extension. |

---

## Part M — Final Decision Gate & Sign-Off

### Explicit Answers to Mandatory Decision Gate Questions:

1. **Is the self-approval bypass confirmed?**  
   **YES (CONFIRMED).** Proven with line citations: `VerificationDocumentService.reconcileEntityVerification` swallows `ForbiddenException` from `SellingEntityService.updateStatus` and executes fallback `sellingEntityRepo.updateOne` forcing `status: APPROVED, isVerified: true`.
2. **Is it reachable in production?**  
   **YES (REACHABLE).** Reachable via `PATCH /verification-documents/:id/review` when an administrator reviews a document submitted by a secondary employee/member of their own company.
3. **Is `AdminSellerService` a production attack surface?**  
   **NO.** It has zero HTTP route bindings and is not injected by any production component. It is invoked strictly within test fixtures.
4. **Is the proposed remediation design complete?**  
   **YES.** The design completely separates public DTOs from internal verification options, eliminates mass assignment risks, unifies transaction atomicity under `runSafeTransaction`, repairs cache eviction, and preserves 100% backward compatibility.
5. **Are there unresolved questions?**  
   **NO.** All technical questions regarding API boundaries, actor provenance, token revocation, state transitions, and cache boundaries are completely resolved.
6. **Which implementation batch should be authorized first?**  
   **Batch 1 (Canonical State Engine & Internal Workflow Contract)** must be authorized first, as Batches 2 and 3 depend upon the extended `SellingEntityService.updateStatus` internal options and dedicated domain methods.

---
*End of Remediation Design Gate Document. Implementation remains strictly unauthorized.*
