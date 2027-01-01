---
'@ctr/review': patch
---

Capture the complete selected observation, receipt, delay binding, and update target in `planReviewRetryWithDelay` before invoking the injected `clock` callback so clock-time mutation of reused caller objects cannot alter the planned decision.
