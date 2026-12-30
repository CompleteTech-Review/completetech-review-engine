---
'@ctr/worker': patch
---

Add a current-head check wrapper around `assembleTestpilotHeadEvidence` that verifies pull request identity and head SHA before and after collection, withholding combined results when the head moves or verification fails.
