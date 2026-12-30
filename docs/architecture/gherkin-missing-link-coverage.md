# SpecTrace Gherkin missing-link coverage

`analyzeGherkinMissingLinkCoverage` composes `correlateRequirementTraceLinks` and
`correlateGherkinOutlineTrace` over a complete, caller-supplied list of ordinary
Gherkin scenarios and `Scenario Outline` definitions. It distinguishes
completely unlinked scenarios from scenarios whose declared requirement links
cannot be resolved.

## Classification rules

- **Missing reference (`missingReferences`)**: an ordinary scenario or expanded
  outline row with zero declared requirement references across its enclosing
  scopes.
- **Outside authorized inventory (`outsideAuthorizedInventory`)**: a declared
  reference with no matching target in `linkedTargets` when `inventoryComplete`
  is `true`. No unauthorized target details are disclosed.
- **Unknown (`unknown`)**: a declared reference with no matching target in
  `linkedTargets` when `inventoryComplete` is `false`. Absent targets are not
  treated as missing or unauthorized under a partial inventory.
- **Ambiguous (`ambiguousTargets`)**: a declared reference matching multiple
  independent authorized targets, projected to `{ kind, identifier, source? }`.
- **Covered (`covered`)**: a case with at least one declared reference where
  every declared reference resolves uniquely to an authorized target. Any
  unresolved link prevents the entire case from being credited as coverage.

## Identities, bounds, and evidence ceiling

- Ordinary scenarios retain `caseKind: 'scenario'`, `path`, `line`, and
  `scenario`. Expanded outline rows retain `caseKind: 'outline_row'`, `path`,
  `line` (the data row line), `scenario`, `outlineLine`, `examplesLine`, and
  optional `examplesName`.
- Duplicate scenario names in different files remain distinct. Conflicting
  `(path, line)` locations across ordinary scenarios or expanded outline rows
  are rejected with an error.
- Empty `Examples` blocks emit no rows and do not leak block-local references.
- All outputs are sorted deterministically regardless of input ordering.
- Evidence is capped at `model_inferred` (`summary.evidenceCeiling`) and never
  implies test execution (`summary.testExecutionInferred: false`).
- All input counts (`scenarios`, `outlines`, `linkedTargets`, combined cases,
  and references) are bounded, and extra fields on supplied target objects are
  not emitted.

## Offline boundary and caller responsibilities

This module is internal, offline, and not re-exported from the package barrel.
It does not parse raw Gherkin files, fetch GitHub data, or execute external
tools. Callers must parse feature files, normalize requirement references,
authenticate and authorize `linkedTargets`, bind all inputs to one repository
snapshot, and establish whether `inventoryComplete` is true.
