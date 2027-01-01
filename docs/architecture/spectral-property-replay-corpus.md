# Offline Spectral property replay corpus

`packages/evidence/test/spectral-property-replay-corpus.test.ts` replays an
independently labelled synthetic multi-document corpus through the existing
internal helpers `admitSpectralJsonObservations` and
`compareSpectralPropertyLocations`. It measures local APIShield property
attribution without running Spectral, OpenAPI diff, external evaluation suites,
or network calls.

## Coverage

The synthetic corpus uses three reviewed documents (`specs/orders.yaml`,
`specs/billing.yaml`, and a retained clean document `specs/clean.yaml`), a
single trusted Spectral version (`6.14.1`) and ruleset revision
(`apishield-spectral-rev-1`), and distinct absolute checkout roots across
revisions (`/checkouts/rev-base` and `/checkouts/rev-head`):

- **`multi-doc-same-rule-move-past-occurrence-one-severity-change`**: supplies
  identical rule code `oas3-schema` and property path
  `['components', 'schemas', 'Order', 'properties', 'tags']` on two documents,
  moves one repeated occurrence past a second unchanged occurrence while
  changing only the moved occurrence's severity (`1` to `0`), and keeps
  `specs/clean.yaml` free of findings.
- **`string-key-resembling-array-index`**: verifies numeric index `0` and
  string key `'0'` stay distinct under typed `propertyPath` matching.
- **`identical-rule-cross-document-no-credit-shift`**: verifies identical rule
  codes and property paths on two documents stay isolated when one document
  loses its diagnostic.
- **`retained-clean-document-only`**: verifies a clean revision produces zero
  findings.
- **`truncated-observation-set-incomplete-evidence`**: sets `complete: false` on
  `after` and verifies the comparator returns `status: 'incomplete'`,
  `incompleteSides: ['after']`, and an empty `findings` array instead of
  inferring a fix.

## Scoring and controls

Each complete case is scored one-to-one with canonical JSON equality covering
both the typed logical `propertyPath` and the once-converted one-based physical
coordinates (`location.path`, `start.line`, `start.column`, `end.line`,
`end.column`).

- **Local precision and recall** are computed over complete cases only and
  reported separately from `incompleteCases`.
- **Order invariance** replays the multi-document cases with reversed `before`
  and `after` observation arrays and asserts identical findings and scores.
- **Wrong-location control** shifts an expected physical coordinate by `+1` line
  (simulating double coordinate conversion) and separately swaps `'0'` for `0`,
  confirming each yields `truePositives: 0`, `extras: 1`, and `misses: 1`.

## Replay command

Run the focused suite with a single worker:

```bash
pnpm --filter @ctr/evidence exec vitest run --maxWorkers=1 test/spectral-property-replay-corpus.test.ts
```

## Evidence limits

- The corpus is synthetic and self-contained inside the Vitest suite. It does
  not add fixtures to `completetech-review-evals`, set or modify per-agent
  evaluation floors, or alter release gates.
- It uses only the existing `spectral-json-admission` subset and does not
  reference external specs or resolvers.
- It does not execute Spectral or OpenAPI diff, verify tool or ruleset
  provenance, authenticate checkout roots or report completeness, or satisfy the
  external/owner inputs tracked on issues #509 and #512.
- All outputs remain capped at `evidenceLevel: 'static_tool'` (tier 0), which
  does not imply runtime tests, drills, or load tests ran.
