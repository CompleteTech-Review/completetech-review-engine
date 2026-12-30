# SpecTrace Gherkin outline step coverage

`compareGherkinOutlineStepCoverage` compares caller-decoded Scenario Outline
scenarios across two revisions. It identifies a retained, linked outline that
previously had one or more action steps (`When`) and now has none.

## Identity, steps, and links

- The caller supplies a stable normalized scenario `id`. Matching uses this ID,
  so line moves and title edits do not break continuity. Duplicate IDs or
  duplicate source locations within one revision are rejected.
- Step kinds are caller-resolved as `given`, `when`, `then`, or `unknown`.
  Inherited `And`, `But`, and `*` kinds use their resolved meaning. Unknown
  classifications make the comparison inconclusive.
- Requirement references are correlated through
  `correlateRequirementTraceLinks`. Only uniquely authorized references with
  matching kind, identifier, and source in both revisions can produce findings.
  Ambiguous links and incomplete inventories remain inconclusive.
- Inputs contain step kinds and source coordinates, not Examples row values.
  Output retains requirement identity and previous/head locations without
  exposing example values.

## Findings and limits

A loss is reported only when a retained linked outline had at least one
confirmed `When` step in the previous revision and has zero in the head. A
remaining `Then` does not count as an action and does not suppress the finding.
An outline that did not previously have a `When` step is not reported. Incomplete
parsing, unknown dialects, dynamic expansion, unresolved step kinds, ambiguous
links, or incomplete requirement inventories prevent a loss finding.

This offline comparison is capped at `model_inferred`; it does not parse feature
files, discover external issues, or represent test execution. Callers remain
responsible for parsing, stable identity assignment, authorization, inventory
completeness, snapshot binding, and resolving inherited Gherkin keywords.
