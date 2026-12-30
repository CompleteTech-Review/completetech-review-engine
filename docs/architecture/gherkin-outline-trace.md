# SpecTrace Gherkin Scenario Outline trace

`correlateGherkinOutlineTrace` extends offline SpecTrace requirement linking to
Gherkin `Scenario Outline` definitions that contain multiple `Examples` blocks.
It accepts bounded, already parsed outline locations, `Examples` block locations,
example row line numbers, and explicit caller-normalized requirement references
from each enclosing scope.

## Scoping and correlation rules

- Outline-level requirement references are preserved on every emitted row across
  all `Examples` blocks of that outline.
- Block-level requirement references remain local to the rows inside that
  `Examples` block and do not leak to sibling blocks.
- Repeated references within an outline, within a block, or across both scopes
  are deduplicated per row before correlation.
- Empty `Examples` blocks are accepted and emit no scenario rows; their
  block-local references do not appear in the correlated results.
- Rows are sorted deterministically by `path`, `outlineLine`, `examplesLine`,
  `rowLine`, `scenario`, and optional `examplesName`.
- Repeated scenario names remain distinguishable by their outline and row
  locations.
- Each emitted row is passed to `correlateRequirementTraceLinks` with the
  caller-supplied `linkedTargets` and `inventoryComplete` flag. Ambiguous
  matches, `missing` vs `unknown` handling for complete vs incomplete
  inventories, and the `model_inferred` evidence ceiling are inherited directly
  from `correlateRequirementTraceLinks`.

## Parser and caller responsibilities

This helper does not parse raw Gherkin feature files, change tag syntax, fetch
GitHub data, or imply that any scenario executed or passed. The caller or
upstream parser is responsible for:

1. Parsing Gherkin feature files and resolving line numbers for each
   `Scenario Outline`, `Examples` block, and data row (excluding header rows and
   comments).
2. Normalizing explicit requirement references from each enclosing scope into
   exact `{ kind, identifier }` entries (`issue` or `project_requirement` with a
   fully scoped identifier such as `owner/repo#42`).
3. Authenticating and authorizing `linkedTargets`, binding both the parsed
   outlines and the target inventory to the same repository snapshot, and
   establishing whether `inventoryComplete` is true.

All input counts (`outlines`, `examples`, `rows`, raw references, expanded
references, and `linkedTargets`) are bounded. Extra fields on supplied target
objects (such as issue bodies) are not emitted in the result.
