# Borg prune coverage review

`reviewBorgPruneCoverage` is an internal offline RecoveryGuard check that compares
caller-resolved Borg prune rule selection across a `base` and `head` revision for
declared backup series.

## Supported inputs

Each revision supplies:

- `inventoryComplete`: whether the declared backup series inventory for that revision
  is complete.
- `selectionComplete`: whether the prune rule set for that revision is complete.
- `series`: bounded normalized records (`seriesId`, `repository`, `archiveName`,
  `source`). `seriesId` is the stable identifier used to track a series across
  revisions, including when its `repository` or `archiveName` moves.
- `rules`: bounded normalized prune rule records (`ruleId`, `repository`, `source`).
- `memberships`: explicit caller-resolved membership entries (`ruleId`, `seriesId`,
  `selection`: `'included' | 'excluded' | 'unknown'`, optional `source`).

Input validation rejects non-dense arrays, invalid identifiers or source locations,
duplicate `seriesId` or `ruleId` values within a revision, memberships referencing
undeclared rules or series, and collections exceeding the module bounds (1,000 series,
1,000 rules, 10,000 memberships, 10,000 sources per revision).

## Assessment semantics

- **Final retention rule loss (`final-rule-lost`)**: a series present in both
  revisions that was `covered` in `base` and is `uncovered` in `head` (no rule in its
  repository includes it, `head.selectionComplete` is `true`, and no selection metadata
  for its repository is missing, conflicting, or unknown).
- **Overlapping rule reduction (`rule-reduced`)**: a series that loses one or more
  covering rules in `head` but remains covered by at least one other applicable rule.
- **Series removal (`series-removed`)**: a series present in `base` and absent in
  `head` when `head.inventoryComplete` is `true`. This is reported separately from
  `final-rule-lost` because it represents loss of the declared backup series itself.
- **Moved series**: tracked by stable `seriesId`. Changes to `repository` or
  `archiveName` set `moved`, `repositoryChanged`, and `archiveNameChanged`. Coverage is
  evaluated per revision: base coverage against rules in the base repository, head
  coverage against rules in the head repository.
- **Repository isolation**: identical `archiveName` values in different repositories
  remain isolated. A membership linking a rule in one repository to a series in another
  never grants coverage and is reported as `cross-repository-membership`.
- **Separate uncertainty reporting**: unknown, missing, conflicting, or
  cross-repository selections are reported under `unknownSelections`. Incomplete archive
  inventories are reported under `inventoryGaps`. Missing series under an incomplete
  inventory stay `unknown` rather than being reported as removed.
- **Deterministic output**: all lists in the report are sorted deterministically so
  input reordering yields identical output.

## Evidence level and limits

- Every report and series assessment carries `evidenceLevel: 'model_inferred'`.
- This module does not execute Borg, parse shell commands, contact repositories, or
  prescribe a retention period or policy default.
- It cannot prove that backups executed, archives exist, pruning ran as expected, or
  restores succeed.
- Package exports, sandbox execution, and publication are unchanged.
