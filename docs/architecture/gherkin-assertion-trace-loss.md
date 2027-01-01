# Gherkin assertion trace loss

`compareGherkinAssertionTraceLoss` is an internal `@ctr/evidence` helper for
comparing caller-normalized Gherkin scenarios and authorized requirement targets
across two revisions. It reuses `compareGherkinStepOutcomes`, retaining stable
scenario IDs, requirement correlation, and the existing outcome step rules.

## Inventories and findings

Each requirement summary retains the complete contributing scenario locations
and the subset with at least one resolved `Then` outcome in both revisions.
Locations include the feature path, scenario line, scenario name, and stable
scenario ID. A retained scenario that loses every outcome step appears in
`scenarioLosses`; `requirementHasOtherOutcome` records whether a sibling tagged
scenario still has a resolved outcome. `requirementLosses` reports a distinct
whole requirement loss only when the previous complete inventory had assertion
scenarios and the complete head inventory has none. This includes scenarios
removed entirely, such as an outline whose Examples block has no runnable rows.

`And`, `But`, and `*` are counted only according to the caller-provided resolved
step phase. A resolved inherited step in the `then` phase is an assertion.
Removing a requirement tag from a retained stable scenario makes that
requirement unknown, since the tag change does not establish whether the
scenario still contributes to it. Ambiguous links, unresolved step context,
incomplete parsing or dialect knowledge, and incomplete inventories also remain
unknown. Unsupported inputs are never converted into clean coverage or a loss.

## Evidence limits

The helper accepts normalized data; it does not parse feature files, expand
outlines, resolve step definitions, fetch or authorize GitHub data, or execute
tests. The caller must provide stable IDs, exact references, authorized targets,
complete per-revision inventories, and inherited keyword resolution. Output is
always `model_inferred` and explicitly sets `representsTestExecution` to false.
It makes no claim that any scenario ran or passed.
