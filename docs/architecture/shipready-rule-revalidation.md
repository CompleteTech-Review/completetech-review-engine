# ShipReady rule revalidation

`assessRequiredChecksWithRuleRevalidation` is an internal opt-in composition for an already authorized pull request binding. Alongside the binding guard before and after collection, it reads a complete base-branch rules snapshot before reading check inventory and reads it again after inventory settles.

Both rules snapshots must be explicitly marked `complete: true` and pass the existing `assessRequiredChecks` binding and rules schema checks. The composition clones each reader result immediately on resolution so later mutations to reader-owned objects cannot change either comparison or the returned assessment.

Requirement stability compares `context`, `integrationId`, `rulesetId`, `rulesetSourceType`, and `rulesetSource` as a multiset: list order is ignored, while duplicates are preserved with their exact counts. If the requirement set changes, either snapshot is partial or invalid, the pull request binding changes, or any reader rejects, the composition returns `{ status: 'unknown', checks: [] }`. For stable complete inputs, it reuses `assessRequiredChecks` without adding new readiness policy.

This narrows the window in which a ruleset change during check collection can be hidden by a coherent head read. A change immediately after the final observation remains possible; this is not an atomic GitHub snapshot. The tests use injected synthetic readers only and do not call GitHub or prove live API authorization or behavior.
