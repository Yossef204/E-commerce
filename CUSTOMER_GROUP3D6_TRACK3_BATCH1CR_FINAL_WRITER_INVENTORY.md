# CUSTOMER GROUP 3D-6 — TRACK 3
# BATCH 1C-R — FINAL WRITER INVENTORY

**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`

| # | Writer | Method | Persistence Path | Tenant Scope | Status |
| :---: | :--- | :--- | :--- | :--- | :--- |
| **1** | `AuditService` | `logAction` | `AuditLogRepo.create` (`_auditCapability`) | Server-derived `CanonicalTenantContext` (`v2:...`) | **V2 Enforced** |
| **2** | `SellingEntityService` | `updateStatus` | `AuditService.logAction(..., { session })` | `SELLING_ENTITY` (`entity._id`) | **V2 Atomic** |
| **3** | `OrderService` | COD placement / confirmation / cancellation | `AuditService.logAction` | `SELLING_ENTITY` (1) / `CROSS_TENANT` (>=2) | **V2 Enforced** |
| **4** | `AuditLogInterceptor` | `intercept` | `AuditService.logAction` / `emit` | Diagnostic (`req.user`) | **Diagnostic (Best-Effort)** |
| **5** | `AuthenticationGuard` | `canActivate` | `emit('audit.log')` | Diagnostic (`UNKNOWN` / `SELLING_ENTITY`) | **Diagnostic (Best-Effort)** |
| **6** | `ResetTokenGuard` | `canActivate` | `emit('audit.log')` | Diagnostic | **Diagnostic (Best-Effort)** |
| **7** | `AuthService` | `login` | `logAction` / `emit` | Diagnostic / Auth | **V1 Compat** |
| **8** | `PermissionsService` | role methods | `AuditService.logAction` | `GLOBAL` | **V1 Compat** |
| **9** | `VerificationDocumentService` | doc methods | `AuditService.logAction` | `SELLING_ENTITY` | **V1 Compat** |
