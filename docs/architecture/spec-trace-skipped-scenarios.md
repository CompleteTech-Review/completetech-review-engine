# SpecTrace selected and excluded scenario coverage

`correlateRequirementScenarioSelection` combines the authorized requirement
coverage view with a separate scenario selection inventory. Both inputs must be
bound by the caller to the same snapshot. Each selection row identifies a
scenario by exact path, line and title and records only `selected` or `excluded`;
the helper does not interpret project-specific skip tags.

An authorized target is `selected` when at least one of its exact referenced
locations is selected. It is `excluded_only` when it has references, every
reference has a matching excluded row, and the selection inventory is complete.
Targets with no references keep the base coverage result: `unreferenced` for a
complete scenario inventory and `unknown` otherwise. A partial selection
inventory without a known selected reference yields `unknown`. Conflicting
authorized sources remain `ambiguous`, and references outside the authorized
kind and identifier set are rejected. Contradictory selection rows and rows
that do not exactly match a normalized scenario location are rejected.

The bounded output is `model_inferred`, including its selected and excluded
trace locations. Selection means only that the supplied inventory marked a referenced
scenario selected; it does not mean tests ran or passed. The helper is internal,
offline, and does not fetch source data or authorize targets.
