# Helm Job success policy fit

`inspectHelmJobSuccessPolicyFit` checks caller-decoded observations for
`batch/v1` Jobs against the resource identities in a `helm-render-inventory`
projection. It assesses only Jobs whose explicit `completionMode` is `Indexed`
and whose `successPolicy.rules` were supplied. Template paths and document
indexes are taken from the inventory projection.

The supported `succeededIndexes` format is a comma-separated list of
nonnegative decimal indexes and inclusive ascending ranges, such as `0,3-7`.
Whitespace, signs, leading zeroes (except `0`), empty elements, descending
ranges and other Kubernetes representations are unsupported and remain
unresolved. Interval unions are merged before cardinality is calculated, so
overlaps do not inflate the number of selected indexes and large ranges are
never expanded. Indexes must be less than the explicit positive `completions`.
An explicit positive `succeededCount` must fit within the selected index set,
or within all completions when the rule omits `succeededIndexes`.

`ruleIssues` reports definite static rule violations individually.
`ruleAssessments` retains each rule's feasible, infeasible or unknown state;
`overall` is feasible when at least one rule is feasible, infeasible when every
rule is definitely infeasible, and unknown when no rule is feasible and at
least one could not be assessed. Malformed rules are isolated from sibling
rules. Jobs that are non-indexed are not assessed. An incomplete or failed
render is unresolved.

This is a local structural check of normalized render data. It does not execute
Helm, infer Kubernetes scheduling or success behavior, or provide evidence about
a cluster or deployed Job. Its evidence ceiling is `static_tool`.
