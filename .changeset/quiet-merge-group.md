---
'@ctr/review': patch
---

Add an offline merge-group check reporter that reuses a completed PR result when the full Git trees, base commit, effective policy and review inputs match. Callers can use `isFull()` to rotate the reporter after 10,000 distinct attempts.
