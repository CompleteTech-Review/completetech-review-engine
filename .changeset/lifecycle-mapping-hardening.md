---
'@ctr/core': patch
'@ctr/db': patch
'@ctr/review': patch
---

Make lifecycle reconstruction deterministic when timestamps tie by chain-ordering the
events (fromState/toState) with event-type and actor fallbacks, accept offset-aware ISO
datetimes, ignore status-only resolution rows, and cover the blocker+dissent and
accepted-consensus publication semantics.
