# Scenario tag requirement trace adapter

`correlateScenarioTagTrace` is an internal adapter for caller-normalized Gherkin
observations. The caller supplies feature, rule, scenario and Examples locations
and tag locations, plus an explicit mapping from each tag string to one or more
fully scoped issue or project requirement references. The adapter does not parse
Gherkin and does not impose a tag naming convention.

Feature tags apply to their scenarios and rules; rule tags apply to that rule's
scenarios; scenario tags apply to each associated Examples group. Examples tags
are added for that group. A scenario without Examples produces one trace at the
scenario location. Duplicate tags and identical references are deduplicated
within each resulting scenario. A tag with no mapping is returned in `unmapped`.
When a tag maps to multiple distinct references, it is returned in
`ambiguousMappings` and none of those candidates are passed as a resolved
reference. The remaining references are passed to
`correlateRequirementTraceLinks`, which matches only the caller's authorized
target inventory and reports conflicting target records separately.

Inputs are bounded and validated, including relative source paths and positive
line numbers. This is an internal TypeScript adapter; callers must normalize the
observations, authenticate and authorize linked targets, and bind both inputs to
the intended repository snapshot. Unmatched references are `unknown` when the
target inventory is incomplete and `missing` only when the caller marks that
inventory complete. Resolutions remain `model_inferred`: tag association does
not establish implementation, test execution, or satisfaction of a requirement.
No parser, GitHub access, sandbox execution, or corpus mutation is performed.
