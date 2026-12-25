---
'@ctr/github-app': minor
'@ctr/evaluation': patch
---

Applied suggestion inputs now require `observedAt`, the server's first verified observation
of the change. Reuse it on replay. Git committer time is ignored. Precision scoring validates
and copies the finding, review run and agent identifiers before attributing feedback.
