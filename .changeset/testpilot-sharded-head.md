---
'@ctr/evidence': minor
'@ctr/worker': patch
---

Export `composeTestpilotReportShards` and its types from `@ctr/evidence` and connect it to the coverage source used by `assembleTestpilotHeadEvidence` while keeping the unsharded source working and returning unavailable coverage for incomplete or conflicting shards.
