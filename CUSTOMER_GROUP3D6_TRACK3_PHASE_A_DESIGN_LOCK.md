# Phase A Design Lock — BLOCKED

No safe design lock was established. Per the execution protocol, implementation must not begin while critical identity and coexistence decisions remain unresolved. This document records the proposed contract and the evidence preventing its approval.

## Candidate identity contract

The V2 identity shape requested is (identityVersion=2, idempotencyNamespace, sellingEntityId|null, idempotencyKey). Canonical GLOBAL namespace would be v2:GLOBAL; SELLING_ENTITY would be v2:SELLING_ENTITY:<lowercase persisted ObjectId>. Actor would not be a unique-key dimension, but would be included in ownership/payload validation. The exact V2 index would be uniq_audit_idempotency_v2 over ordered keys namespace, seller ID, key; unique, partial {identityVersion:2,idempotencyKey:{$type:'string'}}, simple collation. This is a design candidate only, not implemented or deployment-ready.

## Decision gates not resolved

1. **Trusted context across all writers:** AuditService.logAction currently receives freely constructed DTOs; AuditLogEvent options carry tenant fields; the interceptor derives scope from token claims, decorator selectors, route parameters and response data; SellingEntityService writes directly to the repository/model. No internal-only trusted-context capability is common to these paths.
2. **Persisted operation authorization:** persisted User.sellingEntityId and SellingEntity.primaryOwnerId exist, but do not define actor authorization for every audited resource. Customer-created Review and cross-seller order/payment aggregates cannot meet a blanket seller membership policy. Existing domain authorization is distributed and not exposed in a common audit context contract.
3. **Global authority and system actors:** existing auth guards create anonymous/security events with a manually supplied GLOBAL field. evaluateSuperAdminStatus is the authoritative platform policy; the event code does not consistently invoke it. No unforgeable server-system context protocol exists.
4. **Legacy coexistence:** current V1 writers are spread among direct service, event and raw-repository paths. Adding V2 fields to one central service does not gate raw repository creation. The current unique V1 index remains active and accepts caller-provided namespaces/default AUDIT_DEFAULT; no historical tenant attribution or duplicate preflight has been run.
5. **Index readiness:** no AuditLog catalog verification exists. The schema declares only the V1 index. Production readiness semantics and V2 operation fail-closed behavior cannot be safely introduced until all writers are gated and startup/module lifecycle behavior is defined.
6. **Key contract:** no audit producer currently uses an audit idempotency key in production, and no public API contract for audit key syntax exists. A 200 UTF-8 byte bound can be implemented mechanically, but malformed-key contract and explicit NONE policy require product-level decision.

## Phase boundary

Do not modify the current E11000 catch/recovery, session behavior, generic transaction utility, interceptor transaction semantics, outbox, auth event durability, wallet/payout/escrow/Paymob/Lua logic, or unrelated authorization modules under Phase A. In particular, AuditService currently catches code 11000 and can query using the same supplied session after a 11000; that is a known Phase B matter and remains untouched.

## Required next gate

Before implementation, define a trusted per-target context contract covering every existing producer, specify customer/external actor behavior, and gate every legacy raw/event write. Then approve the migration preflight and deployment operation owner. Stage C was not entered because those decisions are not safely inferable from the current source.
