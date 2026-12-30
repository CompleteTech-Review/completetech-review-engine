# Offline Marketplace trial cancellation tracking

`calculateTrialCancellationTracking` combines complete, verified synthetic trial
history with caller-supplied required stores, completion evidence, unresolved holds
and the current instant. It calls `calculateTrialCapacityWindow`, so a cancellation
immediately leaves zero trial capacity. The tracking deadline is exactly 30 elapsed
days after the recorded cancellation instant and does not move on retries or
reinstallations.

The tracking scope is bound to the historical customer, product, original
installation, trial start and cancellation timestamps. Store completion evidence
must identify the same customer, product, trial start, cancellation and required
store, and must fall between cancellation and the supplied current instant.
Repeated evidence for one store is idempotent. Missing evidence or unresolved
holds keeps the work incomplete; at or after the deadline, incomplete work is
reported overdue. A completion record is derived only when every required store
has matching evidence and there are no unresolved holds.

This is a pure offline record calculation. It does not authenticate history or
evidence, persist records, contact Marketplace or storage systems, issue deletion
instructions, purge data, or establish legal clearance. Caller-supplied evidence
is an input assertion. Retention and hold policy decisions under ADR 0013 remain
open for this workflow; legal/privacy procedure and production integration are
not established by these synthetic tests.
