# SpecTrace Gherkin row link retargeting

`analyzeGherkinRowLinkRetargeting` is an internal offline helper in
`@ctr/evidence` that detects when a requirement still has usable
`Scenario Outline` rows in a revision but has lost specific examples that
demonstrated it in the previous revision.

## How it works

The helper delegates outline validation and authorized trace target coverage to
`analyzeGherkinExampleBindings` for both `before` and `after` revisions:

- **Explicit row correspondence**: callers supply `correspondences` pairing
  exact `{ path, outlineLine, examplesLine, rowLine }` source locations across
  revisions. Identity is never inferred from row order, scenario titles, or
  cell values.
- **Ambiguous mappings**: exact duplicate `(before, after)` pairs are
  deduplicated. Any one-to-many (`side: 'before'`) or many-to-one
  (`side: 'after'`) mapping is excluded from comparison and reported in
  `ambiguousMappings`.
- **Malformed or missing rows**: rows rejected by
  `analyzeGherkinExampleBindings` (for example `ragged_row`,
  `duplicate_column`, `missing_placeholder_binding`, or `empty_examples`) or
  absent from `usableRows` are reported in `unmatchedCorrespondences` along
  with any matching diagnostic codes instead of producing fabricated diffs.
- **Reference origin separation**: each effective requirement reference on a
  usable row is labeled with its origin (`outline`, `examples_block`, or
  `both`). Removing a block-level tag while an outline-level tag remains is
  recorded as a retained reference with `originChanged: true` rather than a
  lost target.
- **Removed and newly attached targets**: for every unambiguous usable pair,
  `removedTargets` and `addedTargets` record the requirement identifier, origin,
  both `before` and `after` source locations, target resolution status
  (`resolved`, `ambiguous`, `missing`, or `unknown`), and whether usable rows
  exist in the opposite revision.
- **Lost demonstrating examples**: `lostExampleRequirements` highlights every
  requirement that lost at least one corresponding usable row reference while
  still retaining at least one usable row in `after`.

## Offline limits and authorization boundaries

- No network access, GitHub calls, or raw Gherkin parsing occur in this helper.
- Extra fields on `authorizedTargets` are stripped before emitting results.
- When `inventoryComplete` is `false`, absent targets report `unknown` rather
  than `missing` or `resolved`.
- All outputs remain capped at `model_inferred` and never imply that any
  scenario executed, passed, failed, or was verified in CI.

## Caller responsibilities

1. Parse raw Gherkin feature files for both revisions and provide accurate line
   numbers and placeholder lists.
2. Supply explicit, reviewed row correspondences between `before` and `after`.
3. Authenticate and authorize `authorizedTargets` for each revision and set
   `inventoryComplete` truthfully.
