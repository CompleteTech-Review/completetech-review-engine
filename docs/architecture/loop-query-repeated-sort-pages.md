# Loop query repeated sort pages

`compareLoopQueryRepeatedSortPages` is an internal, deterministic helper in
`@ctr/evidence` that quantifies redundant candidate-row ordering work for paged
reads inside a loop when the caller explicitly establishes that every page
sorts the same full candidate set. It is not exported from the package entry
point and is not wired into manifests or the Tier 0 sandbox.

## Input contract

Each snapshot (`before` and `after`) declares whether control flow and site
inventory are `complete` and lists at most 10,000 query sites. Sites are paired
across revisions by stable `(functionIdentity, siteIdentity)` using
length-prefixed keys so boundary shifts cannot collide, matching existing loop
data access reporting.

Each site supplies:

- `functionIdentity`, `siteIdentity`, `functionName`, relative `file`, and
  positive `line`
- `multiplicity`: `'unknown'`, `'single'`, or `'repeated'`
- `orderingIdentity`: caller-owned stable identity for the ordering and
  candidate set (never inferred from SQL text)
- `executionStrategy`:
  - `'sort-full-candidate-set-per-page'`: caller explicitly establishes that
    every declared page sorts the same full candidate set
  - `'single-materialization-reused'`: caller confirms a single sorted
    materialization is reused across pages
  - `'independent-ordering'`: caller establishes that pages/iterations perform
    independent orderings rather than re-sorting the same full candidate set
  - `'unknown'`: execution or reuse strategy is unresolved
- `candidateRows`: non-negative safe integer or `null`
- `pageCount`: declared page iteration count (non-negative safe integer or
  `null`)
- `pageSize`: optional positive safe integer or `null`
- `returnedRows`: declared total rows returned across all pages (non-negative
  safe integer or `null`)

Validation rejects duplicate `(functionIdentity, siteIdentity)` pairs,
contradictory `functionName` values for one `functionIdentity`, invalid paths
or control characters, non-safe-integer or negative counts, `single` sites
declaring `pageCount > 1`, zero-page sites declaring `returnedRows > 0`, and
`returnedRows` exceeding `pageCount * pageSize` (checked with exact integer
arithmetic).

## Analytical model and diagnostics

For retained sites with matching `orderingIdentity` where the `after` revision
is `repeated`:

- Under `'sort-full-candidate-set-per-page'`, each declared page submits all
  `candidateRows` to sorting, including partial final pages and trailing empty
  EOF pages:
  - `candidateRowsSubmittedToSort = pageCount * candidateRows` (checked against
    `Number.MAX_SAFE_INTEGER`)
  - `singleMaterializationSortRows = pageCount === 0 || candidateRows === 0 ? 0 : candidateRows`
  - `redundantSortRows = candidateRowsSubmittedToSort - singleMaterializationSortRows`
- Under `'single-materialization-reused'`, the full candidate set is sorted
  once when `pageCount >= 1` and reused across all pages, yielding
  `redundantSortRows = 0` without multiplying by `pageCount`.
- Zero iterations (`pageCount === 0`) produce `0` submitted, baseline, and
  redundant sort rows without overflowing even when `candidateRows` equals
  `Number.MAX_SAFE_INTEGER`.

Diagnostics are emitted in deterministic sorted key order:

- `repeated-sort-work-increased`: emitted when `returnedRows` is unchanged
  between revisions and both `candidateRowsSubmittedToSort` and
  `redundantSortRows` increase on the retained site. Includes `before` and
  `after` locations, partial final page indicators, single-materialization
  baselines, `additionalSortRows`, and `additionalRedundantSortRows`.
- `inconclusive`: emitted at snapshot scope (`incomplete-snapshot`) or per site
  with full function/site attribution for `unknown-multiplicity`,
  `unknown-execution-strategy`, `incomparable-independent-ordering`,
  `missing-count`, `returned-rows-changed`, or `arithmetic-overflow`. Any
  inconclusive site sets the overall result `status` to `'inconclusive'` while
  preserving comparable per-site diagnostics.

Unmatched sites, non-repeated transitions, sites whose `orderingIdentity`
changed across revisions, and `after` sites confirmed as
`'independent-ordering'` or `'single-materialization-reused'` do not report
repeated-sort growth.

## Limitations

- Every result and diagnostic is capped at `evidenceLevel: 'model_inferred'`
  with `patternBasis: 'inferred_request_pattern'`.
- The output is an offline analytical estimate over caller-supplied counts and
  strategies. It makes no claim about the database query plan, index ordering,
  sort operators, memory spills, cache hits, or runtime latency.
- The helper does not parse or execute SQL, inspect source code, contact
  external services, or make blocking review decisions.
- Caller accuracy is required for identity stability, snapshot completeness,
  declared page and row counts, and execution-strategy confirmation.
