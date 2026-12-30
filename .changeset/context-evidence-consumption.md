---
'@ctr/review': patch
---

Accept an optional `TrustedContextEvidenceSource` as the sixth positional parameter of `consumeSharedPrContext` and load the v1 `evidence` section via `loadContextEvidenceSection` inside artifact creation alongside the requirements loader.
