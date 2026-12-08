# CUSTOMER GROUP 3D-6 — POST-MVP EVENT DELIVERY ROADMAP

**Scope:** Deferred until after MVP completion (not implemented).

1. **Transactional Outbox Pattern:** Persist outbox records inside the same MongoDB transaction as `MainOrder` mutations, with lease-based concurrent worker dispatch, crash recovery, and dead-letter handling.
2. **Retry & Observability:** Exponential backoff, metrics on listener failures, and correlation ID tracing.
3. **EventEmitter Improvements:** Formalize synchronous vs. asynchronous vs. durable event contracts and versioning.
