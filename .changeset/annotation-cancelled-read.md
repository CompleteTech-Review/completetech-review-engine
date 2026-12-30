---
'@ctr/evidence': patch
---

Honor `AbortSignal` cancellation throughout asynchronous `ingestCheckAnnotations` reads, provenance lookups, and snapshot return even when an injected reader ignores the signal.
