---
'@ctr/evaluation': patch
---

Add an internal offline helper `firstReviewDeadlineCoverage` over `reviewLatencyByPullRequest` that partitions mapped PRs into within-deadline, late first review, and no verified publication counts with labeled `mappedPullRequests` ratios while keeping overlapping case counts and unresolved mappings separate.
