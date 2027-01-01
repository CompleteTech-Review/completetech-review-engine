---
'@ctr/evidence': patch
---

Add an internal TestPilot sharded hunk confidence projection in `@ctr/evidence` that intersects `buildTestpilotShardCoverageConfidence` file ranges with original diff hunk boundaries, separating complete-test-covered, incomplete-tests-only, and unobserved lines while preserving `model_inferred`, test IDs, missing shard identities, and repository/head bindings.
