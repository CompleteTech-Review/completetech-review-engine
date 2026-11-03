---
'@ctr/core': patch
'@ctr/db': patch
'@ctr/review': patch
---

Add a persisted event sequence so lifecycle reconstruction is deterministic when
timestamps tie, accept offset-aware ISO datetimes, ignore status-only resolution rows
before reconstruction, and cover the blocker+dissent and accepted-consensus publication
semantics.
