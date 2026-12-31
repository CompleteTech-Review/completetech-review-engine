---
'@ctr/evidence': patch
---

Add an internal offline `compareLockProtectedSnapshotConsistency` helper in `@ctr/evidence` to flag composite reads that lose a shared uninterrupted lock acquisition between snapshots as `model_inferred` witnesses.
