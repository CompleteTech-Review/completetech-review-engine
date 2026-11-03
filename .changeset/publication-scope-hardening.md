---
'@ctr/db': patch
---

Tighten suppression and override scope targets so non-scope columns must be null, add the
`overrides (tenant_id, review_run_id)` parent-run index, and cover suppression freeze and
infinity clauses, cross-run feedback, override scope targets and the `stale` check
conclusion.
