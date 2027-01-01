---
'@ctr/review': patch
---

Snapshot scalar request fields (`tenantId`, `runId`, `expectedHeadSha`, and `budgetBytes`) once before awaiting capture admission in `consumeSharedPrContext`, preventing mid-await caller mutation from altering run-binding checks or byte-budget enforcement.
