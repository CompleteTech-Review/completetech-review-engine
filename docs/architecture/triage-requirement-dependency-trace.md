# Triage requirement dependency trace

`buildTriageRequirementDependencyTrace` explains how each decided requirement relates to the selected critical path. It first calls `buildTriagedPlan`, so malformed, missing, ambiguous, or mismatched task mappings and coverage entries fail before a trace is returned. Coverage task keys are translated to hierarchy issue keys only through that builder's validated `taskMappings`.

The result includes every distinct decided requirement in sorted key order. Each entry lists its sorted coverage task keys and corresponding sorted issue keys; requirements with no covering task remain present with empty lists. `pathIssueKeys` is the intersection of those task issue keys with the selected critical path, so hierarchy ancestors on the path do not count as requirement coverage. Specialist operational work is excluded unless its task also references a decided requirement.

`pathIntersection` is `intersects` when at least one covering task issue occurs on the selected path, and `empty` when the path is complete but has no such task. If any duration is missing, the critical path is incomplete and every entry reports `unavailable`; the `criticalPath.missingDurations` list preserves the reason. This helper is an internal offline explanation: it does not modify coverage or triage decisions, approve a plan, set dates, persist data, or write externally.
