---
'@ctr/evidence': patch
---

Add an internal `analyzeTestpilotShardExclusiveRanges` entry point in `@ctr/evidence` to report changed ranges covered exclusively by a single received shard within each complete test execution, suppressing exclusivity when expected shards are missing while preserving `composeTestpilotReportShards`.
