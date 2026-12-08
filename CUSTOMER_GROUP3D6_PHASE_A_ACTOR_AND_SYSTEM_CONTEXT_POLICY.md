# CUSTOMER GROUP 3D-6 — PHASE A
# ACTOR AND SYSTEM CONTEXT POLICY

**Project:** Multi-Vendor E-Commerce Marketplace  
**Backend:** `first-app` — NestJS 11 / Node.js 24 / MongoDB 9 / Mongoose 9 / Redis 7  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Execution Mode:** STRICT READ-ONLY — DESIGN RESOLUTION ONLY

---

## 1. SEPARATION OF THE THREE IDENTITIES

The Phase A design strictly separates:
1. **Actor Identity:** Who or what caused the event (`USER`, `ANONYMOUS`, `SYSTEM`, `WEBHOOK`).
2. **Tenant Identity:** Which tenant or scope owns the audit event (`GLOBAL`, `SELLING_ENTITY`, `CROSS_TENANT`, `UNKNOWN`).
3. **Authorization Proof:** Why the actor was permitted to perform the action (e.g., `ApprovedEntityGuard`, `RolesGuard`, `PermissionsGuard`, verified webhook HMAC).

---

## 2. ACTOR IDENTITY POLICY

| Actor Type | Identity Source | Security Boundary |
| :--- | :--- | :--- |
| **`USER`** | Persisted `User._id` from `AuthenticationGuard` (`req.user.id`) | Never trust `actorId` or `actorType` from request body, query, or untrusted DTOs. Role and `sellingEntityId` are resolved from MongoDB. |
| **`WEBHOOK`** | Provider identifier (e.g., `PAYMOB`) | **Must** pass cryptographic signature verification (e.g., Paymob HMAC) before being recorded as a trusted `WEBHOOK` actor. Unverified requests are `ANONYMOUS`. |
| **`SYSTEM`** | Internal NestJS service/cron context | **Cannot** be asserted by external HTTP callers or untrusted DTOs. Only internal server-side services (e.g., reconciliation jobs) may construct `SYSTEM` context. |
| **`ANONYMOUS`** | `actorId: null` | Permitted only for unauthenticated endpoints (e.g., failed login, invalid reset token, unverified webhook). |

---

## 3. TENANT IDENTITY POLICY

- **Never infer `GLOBAL` merely because `sellingEntityId` is absent.**
- **`VERIFIED_GLOBAL`:** Explicitly established when a sovereign `ADMIN` / `SUPER_ADMIN` (with `user.sellingEntityId === null`) performs a platform-level action.
- **`VERIFIED_SELLING_ENTITY`:** Established from persisted `User.sellingEntityId` or persisted target entity's `sellingEntityId`.
- **`CROSS_TENANT`:** Established for multi-seller `MainOrder` or `Payment` operations spanning multiple `sellingEntityId`s.
- **`UNKNOWN`:** Assigned when tenant context cannot be resolved (e.g., unauthenticated `ANONYMOUS` failure); never promoted to `GLOBAL`.
- **Track 2 Carry-Forward:** Account for the documented Track 2 limitation that JWT claims alone are insufficient; `AuthenticationGuard` validates against MongoDB.
