---
'@ctr/evaluation': patch
---

Add a private offline per-head latency breakdown helper alongside `reviewLatencyByPullRequest`, reusing its validation and preserving overall PR and preset results while retaining each reviewed head's earliest eligible publication, admission pairing, unavailable observations, and deadline classification.
