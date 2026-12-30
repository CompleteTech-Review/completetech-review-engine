# Gherkin background edit trace

`traceGherkinBackgroundEdits` accepts caller-decoded, normalized feature records:
repository relative feature paths, feature and rule background step line locations,
scenario locations and names, explicit rule membership, per-scenario requirement
references, and sorted non-overlapping changed line ranges. A changed feature
background step affects every scenario in that feature. A changed rule background
step affects scenarios assigned to that rule. If rule membership is absent while a
rule background changed, scenarios without membership are returned as incomplete
candidates; known membership in another rule is not crossed.

The result passes references from affected scenarios to
`correlateRequirementTraceLinks`. It retains resolved links with
`model_inferred` attribution, ambiguous authorized targets, and missing targets.
Missing links are `unknown` whenever either authorized inventory or feature scope
is incomplete. Scenario titles are never used as identity: equal titles at
different source lines remain distinct. Range endpoints are inclusive, so an
adjacent unchanged line does not match.

This internal projection is bounded to 10,000 features, scenarios, rules, step
locations, changed ranges and linked targets, with source lines capped at one
million. The caller must authenticate and bind the decoded features, changed
ranges, rule membership and authorized links to the same reviewed revision. The
supported subset does not parse Gherkin, infer requirement links from prose,
execute scenarios, query GitHub Projects, or prove that supplied locations and
scope are accurate. `scopeComplete` and `inventoryComplete` are caller assertions.
