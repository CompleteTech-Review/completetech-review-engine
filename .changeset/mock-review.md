---
'@ctr/review': minor
---

Add the deterministic mock review pipeline: a versioned mock agent, a mock model
gateway that produces fixture findings, an evidence-based blocking decision recorded
separately from execution status, and a publisher dry run that stores the review and
check payload against the head SHA without writing to GitHub.
