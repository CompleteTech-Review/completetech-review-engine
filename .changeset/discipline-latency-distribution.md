---
'@ctr/evaluation': patch
---

Add a private offline helper (`disciplineLatencyDistribution`) that computes nearest-rank median, p95, and p99 time to first review per versioned evaluation group and discipline from validated `disciplineFirstReview` PR rows alongside missing mapping, unresolved mapping, pending, late, and failure counts.
