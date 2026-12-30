---
'@ctr/review': patch
---

Add an offline `assemblePostedFingerprintHistoryFromPages` helper that validates bounded, contiguous, snapshot-consistent PR receipt pages before invoking `projectPostedFingerprintHistory`.
