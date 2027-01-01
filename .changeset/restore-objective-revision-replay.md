---
'@ctr/review': patch
---

Add an internal offline `replayRestoreObjectiveRevision` helper in `@ctr/review` that replays one immutable snapshot of isolated restore drill observations under two explicitly supplied objective revisions while retaining the baseline evidence outcome and keeping hypothetical verdicts out of finding promotion.
