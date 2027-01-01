---
'@ctr/evidence': patch
---

Add internal `projectPipelineAttemptJobCoverage` to connect `projectPipelineRunHistory` with caller-normalized job inventories for exact run attempts, separating absent jobs in complete inventories from unobserved jobs in partial ones without borrowing across attempts or heads. Include the offline `pipeline-attempt-job-coverage-v1` synthetic corpus, Vitest suite, and architecture documentation.
