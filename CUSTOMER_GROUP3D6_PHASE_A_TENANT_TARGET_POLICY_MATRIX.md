# CUSTOMER GROUP 3D-6 — PHASE A
# TENANT & TARGET POLICY MATRIX

**Project:** Multi-Vendor E-Commerce Marketplace  
**Backend:** `first-app` — NestJS 11 / Node.js 24 / MongoDB 9 / Mongoose 9 / Redis 7  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Execution Mode:** STRICT READ-ONLY — DESIGN RESOLUTION ONLY

---

## 1. VERIFIED SOURCE FACTS VS INFERENCES

- **Verified Source Facts:**
  - `AuditLogInterceptor` wraps routes decorated with `@Auditable()` (e.g., `BrandController`, `CategoryController`, `CouponController`, `ProductController`, `OrderController`).
  - `AuditService.logAction()` is invoked directly by `AuditLogInterceptor`, `AuthService`, `PermissionsService`, `VerificationDocumentService`, and via `EventEmitter2` (`audit.log`) by `AuthenticationGuard`, `ResetTokenGuard`, and `AuthService`.
  - `User.sellingEntityId` and `SellingEntity.primaryOwnerId` are the persisted tenant relationship fields.
- **Unresolved Business Decisions:**
  - Whether multi-seller `MainOrder` / `Payment` events should emit one cross-tenant aggregate record or fan-out per-seller scoped records.
  - Whether same-tenant, different-actor idempotency keys should return `409 Conflict` or create separate actor-scoped records.

---

## 2. COMPLETE PRODUCER-TO-TARGET POLICY MATRIX

| Target Entity | Producer Component & Method | Actor Type & Source | Tenant Scope | Tenant ID Source | Authorization Proof | Scope Type | Tx / Independent | Current Behavior | Required Future Behavior |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Product** | `ProductController` (`@Auditable`) | `USER` (`req.user.id`) | `SELLING_ENTITY` | `req.user.sellingEntityId` | `ApprovedEntityGuard` + `RolesGuard` | Single-Tenant | Independent (`AuditLogInterceptor`) | No `idempotencyKey`; no tenant prefix | Server-enforced `TENANT:<id>:AUDIT` |
| **Inventory / Variant** | `InventoryService` / `ProductController` | `USER` (`req.user.id`) | `SELLING_ENTITY` | Derived via `Product.sellingEntityId` | `ApprovedEntityGuard` | Single-Tenant | Transactional (`{ session }`) when stock-coupled | Some writes lack `idempotencyKey` | Atomic with stock mutation when session passed |
| **MainOrder** | `OrderController` / `OrderService` | `USER` (Customer) | `CROSS_TENANT` (or `GLOBAL` if platform) | `Order.sellingEntityIds[]` | Customer owns order | **Cross-Tenant** | Transactional for checkout; Independent for HTTP | Defaults to `GLOBAL` when `sellingEntityId` absent | **Must NOT infer `GLOBAL`**; mark `CROSS_TENANT` |
| **Payment** | `PaymentService` / `PaymentWebhookController` | `USER` or `WEBHOOK` | `CROSS_TENANT` or `SELLING_ENTITY` | `Payment.orderId` -> `Order` | Verified Paymob HMAC / `req.user` | **Cross-Tenant** | Transactional for capture/refund | Webhook actor not strictly separated | Require verified `WEBHOOK` signature boundary |
| **Return** | `ReturnController` (`@Auditable`) | `USER` (Customer/Seller) | `SELLING_ENTITY` | `Return.sellingEntityId` | Order/Entity ownership | Single-Tenant | Independent | Body fallback removed | Server-derived `sellingEntityId` |
| **SellerPayout** | `SellerPayoutController` / `Service` | `USER` (Seller/Admin) | `SELLING_ENTITY` | `PayoutRequest.sellingEntityId` | `ApprovedEntityGuard` / `SUPER_ADMIN` | Single-Tenant | Transactional (`{ session }`) | Financial boundaries locked | Preserve financial locks; add V2 namespace |
| **Review** | `ReviewController` (`@Auditable`) | `USER` (Customer) | `SELLING_ENTITY` (Target) | `Product.sellingEntityId` | Customer purchased product | Single-Tenant (Target) | Independent | Actor is Customer, Target is Seller | Separate `actorId` from `target.sellingEntityId` |
| **Brand** | `BrandController` (`@Auditable`) | `USER` (Admin/Seller) | `GLOBAL` or `SELLING_ENTITY` | `req.user.sellingEntityId` (null for Admin) | `RolesGuard` (`ADMIN` / `SELLER`) | Both variants | Independent | `ADMIN` -> `GLOBAL`; `SELLER` -> `SELLING_ENTITY` | Enforce `GLOBAL` only for verified `ADMIN` |
| **Coupon** | `CouponController` (`@Auditable`) | `USER` (Admin/Seller) | `GLOBAL` or `SELLING_ENTITY` | `req.user.sellingEntityId` | `RolesGuard` | Both variants | Independent | Platform vs Seller coupons | Server-derived scope |
| **Category** | `CategoryController` (`@Auditable`) | `USER` (`ADMIN`) | `GLOBAL` | `null` | `RolesGuard` (`ADMIN`) | `GLOBAL` | Independent | Sovereign admin action | `GLOBAL:AUDIT` |
| **User** | `UserController` / `PermissionsService` | `USER` (`ADMIN`/Self) | `GLOBAL` or `SELLING_ENTITY` | Target user's `sellingEntityId` | `PermissionsGuard` / Self | Both | Independent | `PermissionsService.logAction` | Enforce `TENANT:<id>` or `GLOBAL` |
| **VerificationDocument** | `VerificationDocumentService` | `USER` (Seller/Admin) | `SELLING_ENTITY` | `doc.sellingEntityId` | Entity owner or `ADMIN` | Single-Tenant | Independent | Direct `auditService.logAction` | Server-derived `TENANT:<id>` |
| **SellingEntity** | `SellingEntityService` | `USER` (Owner/Admin) | `SELLING_ENTITY` | `entity._id` | `ApprovedEntityGuard` / `ADMIN` | Single-Tenant | Transactional (`{ session }`) | Updates `tokenVersion` atomically | Pass `{ session }` where atomic |
| **Auth / Session** | `AuthService`, `AuthenticationGuard`, `ResetTokenGuard` | `USER` or `ANONYMOUS` | `GLOBAL` or `SELLING_ENTITY` | `user.sellingEntityId` (if known) | JWT / Credentials / Reset Token | Both | Independent (`audit.log` event) | `EventEmitter2` listener (non-durable) | Documented non-critical diagnostic path |
