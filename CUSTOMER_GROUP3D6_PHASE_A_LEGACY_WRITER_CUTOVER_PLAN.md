# CUSTOMER GROUP 3D-6 — PHASE A
# LEGACY WRITER INVENTORY & CUTOVER PLAN

**Project:** Multi-Vendor E-Commerce Marketplace  
**Backend:** `first-app` — NestJS 11 / Node.js 24 / MongoDB 9 / Mongoose 9 / Redis 7  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Execution Mode:** STRICT READ-ONLY — DESIGN RESOLUTION ONLY

---

## 1. ACTUAL WRITER INVENTORY

| Entry Point | Direct Repo Write? | Accepts Caller Tenant/Actor? | Participates in Mongo Session? | Can Bypass Identity Policy? | Required Migration Action |
| :--- | :---: | :---: | :---: | :---: | :--- |
| `AuditService.logAction` | Yes (`AuditLogRepo.create`) | Yes (DTO fields) | Yes (`options?.session`) | **Yes** (if caller omits namespace) | Enforce server-derived V2 namespace & identityVersion |
| `AuditLogInterceptor` | No (calls `logAction` / `emit`) | No (`req.user` only) | No | Yes (omits `idempotencyKey`) | Keep independent durable path; pass server-derived scope |
| `AuthenticationGuard` | No (`eventEmitter.emit('audit.log')`) | No (internal) | No | No | Route through `AuditService.logAction` with `UNKNOWN`/`GLOBAL` |
| `ResetTokenGuard` | No (`eventEmitter.emit('audit.log')`) | No (internal) | No | No | Route through `AuditService.logAction` |
| `AuthService` | No (`logAction` / `emit`) | No (internal) | Optional | No | Standardize V2 namespace |
| `PermissionsService` | No (`auditService.logAction`) | No (internal) | No | No | Standardize V2 namespace |
| `VerificationDocumentService` | No (`auditService.logAction`) | No (internal) | No | No | Standardize V2 namespace |

---

## 2. SAFE CUTOVER SEQUENCE

1. **Do NOT drop the V1 index** or rewrite, delete, or re-sign historical `AuditLog` records (preserves HMAC integrity).
2. **Legacy `AUDIT_DEFAULT` Records:** Grandfathered in place. V2 writers use `identityVersion: 2` and server-enforced `TENANT:<id>:` / `GLOBAL:` namespaces, which cannot collide with `AUDIT_DEFAULT`.
3. **Dual-Write / Gating:** Gate V2 writes behind `identityVersion: 2` only after the V2 unique index is verified present at startup.
