# Discipline measurement coverage

`disciplineMeasurementCoverage` in
`packages/evaluation/src/discipline-measurement-coverage.ts` is an internal
offline report that exposes which discipline-level pull request results have
both actual cost evidence and verified first-review evidence. It performs no
storage, provider, network, pricing, quality-gate, or public export operation.

## Inputs and validation

The helper accepts one caller-trusted, tenant-isolated corpus snapshot together
with:

- `assignments`: validated single case-to-discipline assignment per `caseId`
- `runs`: recorded evaluation receipts and exact versioned configurations
- `mappings`: case-to-PR mappings matching the configuration preset
- `observations`: actual cost observations keyed by evaluation run and case
- `admissions` and `publications`: admission and verified publication receipts
- `asOfMs` and `deadlineMs`: non-negative safe-integer cutoffs

Inputs are validated as plain data objects and dense arrays, then cloned before
calling `disciplineCostByPr` and `disciplineFirstReview`. Because
`disciplineCostByPr` runs first, the single-assignment-per-case rule from
`disciplineReceipts`, corpus digest checks, mapping conflicts, and observation
identity rules are enforced before `disciplineFirstReview` runs.

## Counting rules

Groups are keyed by exact corpus digest, versioned agent, preset, model, and
discipline. Within each group, the PR universe contains distinct mapped
`(repository, pullRequestNumber)` pairs belonging to completed runs assigned to
that discipline. Repository is part of PR identity, so identical PR numbers in
different repositories remain distinct. Repeated heads mapped to the same PR
collapse into one distinct PR entry.

- `costMeasured` is `true` only when every completed case mapped to that PR in
  the group has an observed cost record. A recorded `actualMicros: 0` counts as
  measured. Missing observations never fill in zero.
- `firstReviewMeasured` is `true` when `disciplineFirstReview` reports at
  least one verified publication (`observedCases > 0`) for that PR at or before
  `asOfMs`. Pending, failed, or missing admissions do not count.
- `pullRequests` counts distinct mapped PRs across `both`, `costOnly`,
  `firstReviewOnly`, and `neither`.

Group-level `costCoverage`, `costPerPrStatus`, `missingMappingCount`,
`unresolvedMappingCount`, and `incompleteRuns` / `incompleteRunCount` are
retained separately from the PR category counts. Top-level `incompleteRuns` and
`incompleteRunCount` summarize incomplete evaluations across the corpus.

## Limits

This helper validates consistency across caller-trusted offline records. It does
not authenticate assignments, receipts, billing observations, or publication
receipts, and it does not establish live billing, GitHub delivery, pricing, or a
release gate.
