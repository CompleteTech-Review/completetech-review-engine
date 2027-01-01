---
'@ctr/review': patch
---

Add internal offline check `planReviewRetryWithExpectedBody` wrapping `planReviewRetryWithDelay` to reject returned accepted or completed receipts whose opaque body digest does not exactly match the caller-supplied expected digest.
