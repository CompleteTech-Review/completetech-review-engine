---
'@ctr/review': minor
'@ctr/github-app': minor
---

Carry an optional pre-run review quote into queued aggregate check-run creation using `presentReviewQuote`, bound to the exact run ID, head SHA, and caller-supplied automatic line limit. Extend the GitHub check client's queued create validation and body projection to accept only `{ title, summary, text }` while preserving the existing wire shape when no estimate is supplied.
