---
'@ctr/planner': patch
---

Return independent `OwnedDraftVersion` records from `reviseDraftFromAnswer` on both new revisions and exact answer replays, and reject duplicate non-null historical answer references instead of selecting the first match.
