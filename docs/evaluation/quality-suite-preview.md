# Quality suite preview fixtures

The dashboard quality preview (`/dashboard-preview/quality`) renders a dedicated
`Nightly and pre-release suite summaries` section (`SuiteResults` in
`apps/web/app/dashboard-preview/quality/suite-results.tsx`).

This section is visibly separated from the existing sample agent time series and
per-agent precision series. It uses synthetic offline fixtures only—no production
data connection, cross-app import, notification delivery, or navigation change is
introduced.

## Fixture source

The local fixtures follow the offline `FullSuiteDelivery` / `FullSuiteResults`
summary shape documented in [full-suite-results.md](full-suite-results.md) (and
implemented in `packages/evaluation/src/full-suite-results.ts`):

- `version`: `1`
- `runKind`: `nightly` or `pre-release`
- `runIdentity`: stable run identifier token/digest
- `status`: `complete` or `partial`
- `expectedRuns` and `completedRuns`: bounded non-negative integers
  (`completedRuns <= expectedRuns`, max `1000`)
- `missing`, `duplicate`, and `groups`: arrays bounded to `1000` entries;
  `unexpected` and `unfinished`: arrays bounded to `10,000` entries, matching
  the full-suite receipt input limit. Duplicate `runIds` are also bounded to
  `10,000`. Raw receipt bodies are not accepted or rendered.
- `status` is `complete` only when `expectedRuns` is greater than zero,
  `completedRuns` equals `expectedRuns`, and `missing`, `duplicate`,
  `unexpected`, and `unfinished` are empty. Otherwise it is `partial`.
- `groups`: corpus summary groups exposing only bounded counts and numeric/null
  metrics (`precision`, `recall`, `blockingPrecision`, `falseBlockRate`,
  `inlineCommentsPerPr`), with `timeToFirstReviewStatus` and `costPerPrStatus`
  shown as `Not measured`
- `notification`: `not-needed`, `sent`, or `failed`, kept separate from the
  evaluation outcome

All digests and metrics in `syntheticSuiteFixtures` are illustrative synthetic
examples, not live evaluation runs or dashboard publications.

## Boundary validation and display rules

- `parseSuiteSummary` validates incoming objects at the web boundary and returns
  only the limited display fields. Unknown properties (such as raw receipts,
  configuration bodies, prompts, or provider output) are stripped and never
  rendered.
- Malformed inputs fail closed with a readable `Outcome: Invalid summary input`
  status message without echoing raw input values.
- Failed runs (`unfinished` entries with `status: 'failed'`), missing data
  (`missing` slots), and failed notifications (`notification: 'failed'`) are
  displayed with distinct, color-independent text labels. A failed notification
  explicitly notes that the evaluation outcome is unaffected.
- Unavailable rates (`null` or omitted) render as `Unavailable` even when
  adjacent metrics are `0` (`0.0%` or `0.0`).

## Open limits

- Connecting live nightly and pre-release suite runs to the dashboard requires
  owner approval of the evaluation matrix, live-model spend, scheduling, and
  backend publication wiring.
- External failure alert delivery remains outside this offline preview.
