---
'@ctr/review': minor
---

Compose the estimate-enabled aggregate check-run lifecycle with `executeOfflineLargePrReview` in `packages/review/src/quote-before-mock-execution.ts`. Capture an immutable snapshot once, derive the quote and large-PR mode from that snapshot, require injected confirmation of the queued estimate and a current-head recheck before starting mock work, and block execution on failed confirmation, cancellation, or changed head.
