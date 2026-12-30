# SpecTrace requirement scenario coverage

`correlateRequirementScenarioCoverage` provides the reverse view of
`correlateRequirementTraceLinks`. The caller supplies the explicitly authorized
target set and normalized scenario inventory. Every supplied target appears in
the result, including targets with no matching reference.

Targets are scoped by both kind and fully scoped identifier, keeping issue
identity separate from Project requirement identity. Scenario locations are
unique per target and sorted by path, line and scenario name. Repeated tags and
repeated inventory entries do not duplicate locations. Conflicting authorized
source records remain `ambiguous`; a target with one or more exact matches is
`referenced`. A target with no match is `unreferenced` only when the caller says
the scenario inventory is complete; otherwise its status is `unknown`.

The helper delegates correlation and validation to
`correlateRequirementTraceLinks`. Referenced locations retain `model_inferred`
evidence. This is a trace association only: it does not claim that a scenario
passed or that a requirement was implemented. The caller must authenticate and
authorize targets and bind the target set and scenario inventory to the intended
snapshot. The helper is offline and does not fetch issue or Project data.
