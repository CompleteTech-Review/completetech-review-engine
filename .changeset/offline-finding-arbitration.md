---
'@ctr/review': minor
---

Add an offline arbitration helper that retains corroborated, reproducible
blockers and routes other synthetic review disagreements to human review.
The helper rejects blank and whitespace-padded agent IDs before evaluating
corroboration.
