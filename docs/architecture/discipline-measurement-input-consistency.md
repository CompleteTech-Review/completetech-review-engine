# Discipline measurement input consistency

`disciplineCostByPr` (`packages/evaluation/src/discipline-cost-by-pr.ts`) and
`disciplineFirstReview` (`packages/evaluation/src/discipline-first-review.ts`)
previously passed caller-supplied inputs to other validation reports
(`disciplineReceipts` / `baselineCostEvidenceReport`, and
`reviewLatencyByPullRequest`) and then revisited the caller collections during
grouping and coverage counting. A changing collection (for example, a swapping
`Symbol.iterator`, a `Proxy`, an accessor property, or post-read mutation) could
make validation and aggregation observe different case assignments, PR mappings,
receipts, or measurements.

## Change

Both functions now capture a single detached plain-JSON snapshot of their inputs
at entry via the shared internal helper
`packages/evaluation/src/discipline-measurement-input.ts`:

- Top-level `input` must be a plain, non-array, non-`Proxy` object with no symbol
  own keys. Required fields are read via own enumerable data property
  descriptors without invoking getters or traversing prototypes.
- `snapshotDisciplineCommonInputs` captures the shared `assignments` and
  `mappings` arrays once before downstream validation and grouping, retaining
  each caller's existing length bounds (`1..32` assignments for
  `disciplineCostByPr`, `0..10_000` assignments for `disciplineFirstReview`).
- `snapshotDisciplineMeasurementArray` requires a dense, non-`Proxy` array with
  no extra own named or symbol keys (including custom own `Symbol.iterator`).
  Each entry is read through its own enumerable data descriptor, validated
  individually with `evaluationDocumentDigest` (retaining per-entry node, depth,
  and byte limits without imposing a single-document limit across the whole
  collection), and cloned into plain data with `JSON.parse(JSON.stringify(entry))`.
- `disciplineCostByPr` snapshots `corpus`, `runs` (max `10_000`), and
  `observations` alongside `assignments` and `mappings`. Optional observation
  fields (`committedMicros`, `reservedMicros`) remain omitted when absent and
  preserved when present as numbers (including `0`).
- `disciplineFirstReview` snapshots `receipts`, `admissions`, `publications`,
  `asOfMs`, and `deadlineMs` alongside `assignments` and `mappings`, and passes
  only the captured snapshot arrays to both the full validation call and each
  per-discipline call to `reviewLatencyByPullRequest`.

Public types, denominators, replay deduplication, missing-coverage semantics,
and shared-PR counting rules are unchanged.

## Limits

- Offline only: performs no database, network, GitHub API, or model provider I/O.
- Does not authenticate caller-supplied receipts, mappings, admissions,
  publications, or cost observations against live GitHub or billing state, and
  does not verify tenant isolation.
- Enforces existing per-entry document limits from `evaluationDocumentDigest`
  and array length bounds (`1..32` assignments and `0..10_000` runs for
  `disciplineCostByPr`; `0..10_000` assignments for `disciplineFirstReview`).
- Internal to `@ctr/evaluation`; not exported from the package barrel.
- Optional fields explicitly set to `undefined` remain rejected by
  `evaluationDocumentDigest`, matching the existing validation contract of
  `baselineCostEvidenceReport`.

## Evidence level

Offline unit tests in
`packages/evaluation/test/discipline-measurement-input-consistency.test.ts`,
`packages/evaluation/test/discipline-cost-by-pr.test.ts`, and
`packages/evaluation/test/discipline-first-review.test.ts` cover swapping
iterators, proxies, sparse arrays, accessor properties, conflicting mappings,
assignment length bounds, optional cost fields, absent measurements, replayed
receipts, legitimate shared PRs, and reconciliation with
`baselineCostEvidenceReport` and `reviewLatencyByPullRequest`. No live GitHub,
database, or full-monorepo test suite run was performed for this change.
