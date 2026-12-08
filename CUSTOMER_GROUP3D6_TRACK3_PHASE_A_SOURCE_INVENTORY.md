# Phase A Source Inventory

Status: Stage A source inspection completed read-only on 2026-11-29. No source, test, configuration, database, Redis, or Git content was changed. Baseline at inspection: Git root E:/nest; HEAD 7697a83c762d5635d55bd5e86c1920057f6f6f56; 124 tracked modifications; one deleted tracked path; 140 untracked paths; zero staged changes.

## AuditLog write and capture paths

| Path | Evidence | Current behavior / tenant authority concern |
|---|---|---|
| AuditService.logAction | src/modules/audit/audit.service.ts:249 onward | Central repository writer. Accepts CreateAuditLogDto. Invalid actor IDs become all-zero ObjectId; seller ID is parsed from DTO; tenantScope is caller-supplied or inferred; namespace uses caller value or AUDIT_DEFAULT. |
| Event listener | audit.service.ts:428 onward; src/common/events/audit-log.event.ts | audit.log listener copies event options actorType, tenantScope, sellingEntityId, idempotencyNamespace and idempotencyKey into DTO. Caller options can supply tenant authority. Listener swallows persistence errors. |
| HTTP success/failure interceptor | src/common/interceptors/audit-log.interceptor.ts:115,117,182,184 | Calls AuditService directly or emits audit.log. resolveTenantAttribution reads request-user seller claim, custom decorator extractor, response entity, admin route param, else GLOBAL. It is not transaction-bound and catches audit failures. Response/route selectors are not persisted tenant proof. |
| Authentication security events | src/common/guards/authentication.guard.ts: recordTokenRejected; src/modules/auth/guards/reset-token.guard.ts | Emits direct/event writes with manually supplied GLOBAL scope; actor identity may be absent or token-derived. Needs explicit server policy for anonymous/rejected credentials. |
| Auth service security audit | src/modules/auth/auth.service.ts:87 onward and recordSecurityAudit callers | Payload accepts actorType, sellingEntityId and tenantScope. Direct call or event fallback passes tenant fields onward. Some callers have persisted user/seller state, but there is no enforced context object. |
| Order domain events | src/modules/order/order.service.ts around 1474,1726,2595,2649 | Emits AuditLogEvent. No audit idempotency key construction found in these production paths. Events describe MainOrder, a cross-seller aggregate. |
| Payment domain event | src/modules/payment/payment.service.ts around 280 | Emits AuditLogEvent for Payment; actor and tenant are not represented by a trusted audit context. |
| Permission changes | src/modules/permissions/permissions.service.ts around 238,359,416 | Direct AuditService calls. Target user and operator context must be related to persisted User/SellingEntity records before tenant attribution. |
| Verification document changes | src/modules/verification-document/verification-document.service.ts around 349,371,616 | Direct AuditService calls for owner/document events. Owner type/ID are persisted, but context and actor membership policy are not common with other producers. |
| SellingEntity status update | src/modules/selling-entity/selling-entity.service.ts around 891-895 | Direct AuditLogRepo.create (or model.create fallback) in the transaction. Entity is loaded from persistence and seller ID is that entity, but it bypasses AuditService identity construction and index readiness. |
| Repository | src/models/audit-log/audit-log.repository.ts | Generic create path inherited from AbstractRepo; mutation methods blocked, but no identity gate or index catalog readiness method. |

No other production AuditLog create/save path was found by source search. AuditLogRepo is injected in ReturnService but no create call was found there. Tests and scripts were excluded from production-call inventory.

## DTOs, interfaces, events and namespace construction

- src/modules/audit/dto/create-audit-log.dto.ts exposes optional tenantScope, sellingEntityId, idempotencyNamespace, actorType and idempotencyKey. AuditController currently exposes only GET endpoints, but global ValidationPipe in src/main.ts uses whitelist and forbidNonWhitelisted when DTOs are bound; this does not protect internal calls.
- src/common/interfaces/audit-log.interface.ts persists tenantScope, sellingEntityId, idempotencyNamespace and idempotencyKey.
- src/common/events/audit-log.event.ts options currently expose actorType, tenantScope, sellingEntityId and idempotencyNamespace. AuditService listener forwards these fields.
- Production namespace construction found only in AuditService: caller namespace or AUDIT_DEFAULT fallback. Existing tests supply values such as PAYMENT_OP and AUDIT_DEFAULT; these are not production trust evidence.
- No production audit caller was found to attach idempotencyKey. The order/payment/payout keys are separate business-record identities and must not be silently repurposed for audit identity.

## Schema and index facts

src/models/audit-log/audit-log.schema.ts has tenantScope default GLOBAL, nullable sellingEntityId and optional namespace/key; it has no identityVersion field. Its unique index is {idempotencyNamespace:1,idempotencyKey:1,action:1,targetEntity:1,targetId:1}, partial only on string key; it has no simple collation. Other indexes cover target, tenant/createdAt, actor/createdAt and keyVersion. No AuditLog index readiness or explicit startup catalog check was found. src/shared/modules/audit-log.mongo.module.ts only registers the model. Existing brand module syncIndexes is unrelated and must not be copied as implicit AuditLog production migration.

## User, seller and authorization model

- src/models/user/user.schema.ts stores sellingEntityId as a single ObjectId relationship and persisted role/status.
- src/models/selling-entity/selling-entity.schema.ts stores primaryOwnerId.
- Roles in src/common/enums/roles.ts are user, customer, seller, company_admin, admin and super_admin. No CompanyMembership model/service was found.
- src/common/utils/super-admin.policy.ts evaluates persisted active User data; legacy super_admin/superadmin is sovereign, while admin requires effective PLATFORM_SUPER_ADMIN permission. AuthenticationGuard normalizes supported superadmin aliases in token role processing. A raw JWT role is not the audit tenant authority.
- PermissionsGuard has persisted SellingEntity lookup logic for seller/company-admin ownership; target-specific authorization also exists in domain services/guards but there is no single generic audit-target authorization service.
- No companyId field/model is required or proposed.

## Required additional source mapping

Existing audited HTTP target names include Review, User, Return, Category, Coupon, Brand, Order, Product, Inventory, SellingEntity and SellerPayout. Domain targets have different ownership models: Product/Return/SellerPayout are seller-associated; Inventory requires Product lookup; MainOrder/Payment aggregate across sellers; Review is customer-authored against Product; Category is platform-level; Brand/Coupon can be platform or seller-owned; User and VerificationDocument use separate ownership relations. A single blanket membership rule cannot be applied without resolving customer/system/global semantics per target.

## Candidate Phase A scope, not approved for implementation

Potential files include AuditLog schema/repository/module/service/controller; CreateAuditLogDto and IAuditLog; AuditLogEvent; HTTP interceptor; AuthService and authentication/reset guards; OrderService, PaymentService, PermissionsService, VerificationDocumentService and SellingEntityService; a private context/resolver and key validator; and new isolated Phase A unit/integration tests. Exact edits are blocked pending a per-target trusted context and actor policy. No proposed migration file is listed because no migration framework was found; a versioned, non-executed deployment plan is required.

## Unresolved design assumptions

1. Whether seller actor membership is mandatory for all seller-scoped target events, especially customers reviewing/buying from a seller.
2. How authorized server-system context is represented so it cannot be constructed by an arbitrary event producer.
3. Per-target ownership and membership checks before idempotency lookup for all decorator and direct-call targets.
4. Whether current legacy audit writers can all be gated before V2 rollout without disabling required security events.
5. How audit writes that are currently emitted inside an already-open transaction will verify V2 readiness without moving Phase B recovery behavior.
6. Who performs and approves V2 legacy-data collision/ambiguity preflight in the absence of an existing migration system.

These are critical because Stage B explicitly requires stopping before code when trusted authority and coexistence cannot be safely resolved.
