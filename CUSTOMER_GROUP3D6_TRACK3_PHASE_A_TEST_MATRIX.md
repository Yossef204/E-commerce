# Phase A Test Matrix

Status: planned only; no tests were created or executed because the Stage B design gate is blocked. No test is reported as passed.

| Area | Planned verification | Current evidence |
|---|---|---|
| Trusted tenant authority | role authorization, persisted seller relation, malformed/missing seller, unavailable entity, target ownership before lookup | Not implemented; generic resolver contract unresolved |
| DTO/event injection | reject tenantScope, sellingEntityId and idempotencyNamespace; event options cannot override trusted context | DTO/event currently expose these fields |
| Namespace/key | canonical Global/seller forms; 200 UTF-8 bytes, empty/whitespace/control/oversize rejection; case sensitivity/no normalization | No Phase A validator or V2 builder |
| V2 catalog | exact key order, unique/partial/simple collation, V1 retained, fail when missing/wrong | Schema only declares V1; readiness absent |
| Persistence | actual unique behavior in isolated MongoDB, same key across sellers, Global-vs-seller | No Phase A integration test; no database test run |
| Actor policy | same identity different actor conflict without disclosure; USER persisted identity; explicit SYSTEM/WEBHOOK/ANONYMOUS policy | Existing service substitutes zero ObjectId and accepts actorType |

The repository has MongoMemoryReplSet/WiredTiger harnesses, but those do not establish Phase A index behavior until the exact V2 catalog is explicitly ready in the isolated test database. Replica-set concurrency remains outside this phase.
