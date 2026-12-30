---
'@ctr/worker': patch
---

Add deterministic `decideStageRetryWakeup` check connecting `decideProviderBreakerRetry` to delayed retry wakeups without shifting delay or performing I/O.
