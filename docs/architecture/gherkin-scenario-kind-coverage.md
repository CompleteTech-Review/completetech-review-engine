# SpecTrace Gherkin scenario/outline conversion coverage

`detectGherkinScenarioKindCoverageLoss` is an internal offline helper in
`@ctr/evidence` that detects loss of declared concrete requirement coverage
when a plain Gherkin `Scenario` becomes a `Scenario Outline` or a
`Scenario Outline` becomes a plain `Scenario`.

## Comparison rules

- Paired snapshots (`before` and `after`) supply normalized scenario records
  with explicit `scenarioId` identities, `kind` (`scenario` or `outline`),
  requirement `references`, explicit concrete case `id` entries with source
  locations, and `inventoryComplete` flags.
- Scenario correspondence is resolved strictly by exact `scenarioId`. Titles,
  file paths, line numbers, and array or row order are never used to infer
  correspondence.
- For every requirement referenced by a converted scenario, the helper compares
  the unique declared concrete case IDs from `before` against the unique
  declared concrete case IDs across **all** scenarios in `after` for the same
  requirement. A case removed from a converted scenario is not reported as lost
  when another scenario in `after` still declares it for that requirement.
- Repeated case IDs and repeated requirement references are deduplicated before
  comparison.
- Duplicate `scenarioId` values within a single snapshot are rejected as
  invalid input.
- Output lists (`conversions`, `lostCases`, `beforeLocations`,
  `conversionScenarioIds`, and `inconclusiveReasons`) are sorted
  deterministically.
- All supported findings are marked `evidenceLevel: 'model_inferred'`, and the
  result always sets `representsTestExecution: false`.

## Input assumptions and limits

- This helper does not parse raw Gherkin feature files, fetch GitHub data, or
  claim that any scenario or test executed or passed.
- The caller is responsible for parsing feature files, assigning stable
  `scenarioId` values and explicit concrete case IDs across both revisions,
  normalizing `{ kind, identifier }` requirement references, and establishing
  `correspondenceComplete`, `inventoryComplete`, and per-scenario
  `examplesComplete`.
- When `correspondenceComplete`, `before.inventoryComplete`, or
  `after.inventoryComplete` is `false`, or when any scenario marks
  `examplesComplete: false`, the result returns `status: 'inconclusive'` with
  the relevant `inconclusiveReasons` and an empty `lostCases` array.
- Input counts (`scenarios`, raw references, raw cases, and expanded
  reference-by-case pairs) are bounded to `10000`. Extra fields on input
  objects are not emitted in the result.
- Package exports, execution flows, UI, and policy are unchanged.
