# Lock held across synchronous callbacks

RaceWatch accepts caller-normalized dispatch and lock-acquisition observations. Each callback invocation has a stable `callbackCallSiteId`; callback names are descriptive only. A resolved implementation has a caller-supplied `targetId`, and acquisition records must carry the same call-site and target identities. Canonical `lockId` values are compared exactly as supplied.

A witness is emitted only when the dispatch is synchronous, the lock has not been released before dispatch, the lock is explicitly non-reentrant, and the resolved callback takes that same canonical lock in blocking mode. Deferred callbacks, try-acquisitions, reentrant locks, and different lock IDs do not produce a witness. Unresolved and ambiguous target resolution is reported as inconclusive, without guessing an implementation.

Repeated identical observations are deduplicated. The input is bounded to 2,000 total observations. Findings contain the caller dispatch location and callback acquisition location and are always labeled `model_inferred`.

This is a correlation of supplied model evidence. It does not inspect or execute a program, prove that a callback actually runs, establish lock ownership behavior, or demonstrate a runtime deadlock. An incomplete inventory may omit relevant observations.
