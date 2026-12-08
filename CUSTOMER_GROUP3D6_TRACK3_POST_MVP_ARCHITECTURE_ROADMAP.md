# CUSTOMER GROUP 3D-6 — TRACK 3
# POST-MVP ARCHITECTURE ROADMAP (DEFERRED — NOT IMPLEMENTED)

**Scope:** Explicitly deferred until after MVP completion.

1. **Transactional Outbox:** Atomic outbox insertion inside business transactions, lease-based concurrent worker dispatch, retry/dead-letter handling, crash recovery, and observability.
2. **Orchestration / Saga:** Multi-step order/payment/inventory workflows, compensation actions, and workflow state management.
3. **EventEmitter Architecture:** Classify synchronous vs. asynchronous vs. durable vs. diagnostic events, with explicit retry and versioning policies.
4. **Performance & Scalability:** Query profiling, index optimization, Redis latency benchmarking, transaction duration tuning, and load testing.
