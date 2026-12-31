# SpecTrace Gherkin example outcome bindings

`analyzeGherkinExampleOutcomeBindings` checks caller-normalized Scenario Outline
examples for repeated setup and action inputs that carry different stated
outcomes. It composes `analyzeGherkinExampleBindings` and considers only rows
that analyzer reports as usable.

## Classification and comparison

The caller supplies each step's Gherkin source `keyword` and resolved keyword,
using the conventions in `gherkin-step-outcomes.md`. Placeholders on steps
resolved to `given` or `when` form the setup and action tuple. Placeholders on
steps resolved to `then` form the expected outcome tuple. Unresolved and
unclassified steps do not contribute. The helper does not infer semantics from
step prose.

Within one outline, rows are compared across Examples blocks. Header names map
values to placeholders, so columns may be reordered. The setup and action tuple
must match exactly, and the expected outcome tuple must differ for a conflict.
Tuples are compared as arrays, not by joining cell strings. Exact duplicate
rows do not conflict. Each outline is its own scenario scope.

Each conflict retains both source locations and the union of their authorized
requirement references. Output contains no cell values. Unusable rows remain
excluded and the composed binding analysis preserves incomplete coverage.

## Evidence limits

All findings remain `model_inferred`. They describe contradictions in the
caller-supplied static example structure only. No Gherkin parser, requirement
fetch, scenario execution, or test result is involved.
