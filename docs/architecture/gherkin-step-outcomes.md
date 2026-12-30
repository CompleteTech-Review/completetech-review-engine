# SpecTrace Gherkin step outcomes

`compareGherkinStepOutcomes` compares caller-normalized Gherkin scenarios across
two revisions (`previous` and `head`) to distinguish retained scenario
references that still have a stated outcome from those that lose all outcome
steps.

## Matching and authorization

- Scenarios are matched across revisions by their stable normalized `id`, so
  renaming a scenario title or moving its line number preserves continuity.
- Step keywords are caller-resolved (`given`, `when`, `then`, `and`, `but`,
  `star` with `resolvedKeyword` of `given`, `when`, `then`, or `unknown`).
  Inherited `And`, `But`, and `*` steps resolved to `then` count as stated
  outcomes; primary keywords (`given`, `when`, `then`) must agree with their
  resolved meaning.
- Requirement references are joined exclusively through
  `correlateRequirementTraceLinks`. Only uniquely authorized targets with
  matching `kind`, `identifier` (including repository scope such as
  `owner/repo#42`), and `source` participate in retained/loss comparisons.

## Outcomes and inconclusive states

- A loss (`all-outcome-steps-lost`) is reported only on a retained scenario
  that had a confirmed outcome before (`has_outcome`) and confirmed no outcome
  after (`no_outcome`).
- Removing one `Then` step while another `Then` or inherited `And`/`But` outcome
  step remains produces no loss. When another scenario linked to the same
  requirement still has a stated outcome in `head`, the loss marks
  `requirementHasOtherOutcome: true`.
- Incomplete parsing, unknown dialects, dynamic expansion (such as unexpanded
  Scenario Outlines), unresolved inherited keywords without a confirmed `Then`,
  ambiguous authorized links, and incomplete inventories remain inconclusive and
  never produce a loss finding.

## Evidence ceiling

All findings are capped at `model_inferred` and carry
`representsTestExecution: false`. Scenario text and step keywords describe static
specification structure only and never represent executed tests, drills, or
passing verification runs.
