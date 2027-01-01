# Loop query pagination

`compareLoopQueryPagination` is an internal offline helper that compares
caller-normalized observations for paginated reads inside loops across two
revisions. It does not inspect source code, execute queries, or estimate
latency.

## Supported input subset

Each revision snapshot contains a `complete` boolean and up to 10,000 site
observations. Every observation supplies explicit fields for:

- `functionIdentity`, `loopIdentity`, and `siteIdentity`: stable caller-owned
  identities used to match the same paginated request inside the same loop
  across revisions.
- `functionName`, `file`, and `line`: display metadata and validated POSIX
  source location. Within one snapshot, a single `functionIdentity` cannot map
  to contradictory `functionName` values.
- `multiplicity`: `single`, `repeated`, or `unknown`.
- `continuation`: `produced`, `none`, or `unknown`.
- `progression`: `invariant`, `cursor-forwarded`, `offset-advanced`,
  `unrelated-nested-loop`, or `unknown`.
- `bindingName`: optional display label for the page argument binding (or
  `null`). It is never used to match sites or infer equivalence, so a renamed
  binding with the same semantic progression produces no diagnostic.

Sites are matched strictly by `(functionIdentity, loopIdentity, siteIdentity)`.
Duplicate site identities within a snapshot, invalid file paths, invalid
control characters, non-positive or non-safe-integer line numbers, and
inventories exceeding 10,000 entries are rejected.

## Comparison semantics

- Diagnostics are emitted in deterministic code-unit key order.
- A matched site is reported as `repeated-page-request` only when it is newly
  stagnant: in `after`, `multiplicity` is `repeated`, `continuation` is
  `produced`, and `progression` is `invariant`, while `before` did not satisfy
  all three conditions.
- Cursor forwarding (`cursor-forwarded`), advancing offsets
  (`offset-advanced`), single bounded requests (`single`), reads with no
  continuation (`none`), and unrelated nested loops (`unrelated-nested-loop`)
  do not trigger diagnostics.
- Sites that were already repeated and invariant before the revision are not
  re-reported.
- Unmatched sites (present in only one revision) are ignored.
- Incomplete snapshots (`complete: false`) or matched sites with any `unknown`
  value for `multiplicity`, `continuation`, or `progression` return
  `status: 'inconclusive'` with `[{ code: 'inconclusive' }]`.

## Evidence limits

Every result and diagnostic carries `evidenceLevel: 'model_inferred'`. This
helper relies entirely on caller-supplied observations for identity stability,
control-flow completeness, continuation production, and argument progression.
It never executes queries, observes runtime behavior, measures latency, or
proves that a test or load test ran.
