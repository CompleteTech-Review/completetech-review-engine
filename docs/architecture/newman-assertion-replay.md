# Newman assertion replay boundary

Issue #510. `replayNewmanAssertions` in
`packages/review/src/newman-assertion-replay.ts` is a private, offline helper
that maps a bounded, sanitized subset of decoded Newman execution results into
the existing `evaluateApiShieldCi` complete snapshot contract. It does not alter
public exports, live ingestion, credentials, or review publication.

## Identity and selection

- Each request execution is identified by the tuple
  `(collection, item, iteration)` using a collision-free key.
- Duplicate `(collection, item, iteration)` identities in one run and duplicate
  assertion names within the same request execution are rejected as ambiguous.
- Identical assertion text on different requests or different iterations is
  allowed and distinguished by the full `(collection, item, iteration, assertion)`
  target.
- Each binding is supplied independently and must match the reviewed scope
  (`installationId`, `repositoryId`, `headSha`), expected `runId`, and an
  existing completed assertion. Duplicate binding targets are rejected.

## Sanitization and evidence rules

- All input objects are strict (`z.strictObject`), so unexpected fields such as
  request bodies, response samples, headers, cookies, raw error messages, or
  environment values are rejected instead of ingested.
- Bounded caps limit inventories to 200 executions, 100 assertions per
  execution, 2,000 total assertions, 500 bindings, and 1,000 findings.
- Incomplete inventories are rejected: both the replay input and execution
  summary require `complete: true`, and any execution with
  `status: 'error_before_assertions'` is rejected.
- Completed assertion flags map to `skipped` (when `skipped` is true), `failed`
  (when `failed` is true), or `passed` (otherwise). Setting both `skipped` and
  `failed` is rejected.
- Every mapped record is emitted with `tool: 'newman'`, `tier: 1`, and
  `source: 'test'`. A Newman test failure cannot promote a finding to
  `runtime_verified`.
- Existing `evaluateApiShieldCi` behavior handles finding-level promotion,
  duplicate ID rejection, unmatched evidence, and card/summary text.

## Open items

- Live Newman report decoding, sanitization, and authenticated ingestion remain
  outside this private offline helper.
- Current-head race mitigation (#611), non-SARIF delivery activation (#612), and
  owner decisions on allowed APIShield report fields and runtime promotion
  policy (#510) remain open.
