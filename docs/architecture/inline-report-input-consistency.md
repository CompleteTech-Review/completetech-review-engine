# Inline report input consistency

`mappedInlineCommentsReport` in `packages/evaluation/src/mapped-inline-comments.ts`
previously passed `input.evaluations` to `groupedReceiptReport` and then traversed
`input.evaluations` a second time to count `inlineComments`. A changing collection
(for example, one with a swapping `Symbol.iterator`, a `Proxy`, or mutable source
entries) could make the validated group metrics and the inline-comment numerator
describe different runs.

## Change

Before calling `groupedReceiptReport`, `mappedInlineCommentsReport` now captures
plain, bounded snapshots of both `evaluations` and `mappings` once:

- Top-level `input` must be a non-null, non-array, non-`Proxy` object. Its
  `evaluations` and `mappings` fields are read via own enumerable data property
  descriptors, rejecting missing, inherited, non-enumerable or accessor properties
  without invoking getters.
- Each collection is validated with the per-entry approach used in
  `combined-preset-metrics.ts`: it must be a non-`Proxy`, dense array with no extra
  named or symbol own properties (including custom own `Symbol.iterator`) and within
  its length bound (`MAX_EVALUATIONS = 10_000`; `MAX_MAPPINGS = 320_000`, matching
  the maximum of 32 cases per receipt across 10,000 receipts).
- Each entry is read via its own enumerable data descriptor, validated individually
  with `evaluationDocumentDigest` (rejecting non-JSON values, proxies, accessors
  and hooks without imposing a single-document node or byte limit on the entire
  batch), and cloned into plain data with `JSON.parse(JSON.stringify(entry))`.
- `groupedReceiptReport`, run/case indexing and mapping validation all consume the
  captured snapshot arrays only. Non-object mapping entries are rejected cleanly
  with `'Invalid evaluation case pull-request mapping'`.

## Supported inputs

- Plain, single-tenant `MappedInlineCommentsInput` objects whose `evaluations` and
  `mappings` are dense plain arrays of JSON-compatible plain objects (no proxies,
  accessors, sparse holes, extra own properties or symbol keys).
- Existing per-run pull-request counting semantics are unchanged: the same
  `(repository, pullRequestNumber)` across two completed runs counts once per run,
  two cases mapped to the same PR within one run count once, and repository names
  are compared trimmed and case-insensitively.
- Replay deduplication, incomplete coverage (`null` / `'not_measured'`), measured
  zero (`0` / `'measured'`), and independent grouping by corpus and versioned
  `(agent, preset, model)` remain unchanged.

## Limits

- Offline only: performs no database, network, GitHub API or model provider I/O.
- Does not authenticate caller-supplied receipts or mappings against live GitHub
  pull request state or verify tenant isolation.
- Enforces per-entry document limits from `evaluationDocumentDigest` and array
  length bounds (`10_000` evaluations, `320_000` mappings). Very large valid batches
  stay supported across entries because the entire batch is not hashed as a single
  document.
- Internal to `@ctr/evaluation`; not exported from the package barrel.

## Evidence level

Offline unit tests in
`packages/evaluation/test/inline-report-input-consistency.test.ts` and
`packages/evaluation/test/receipt-inline-pr-denominator.test.ts` cover swapped
iterators, proxies, sparse arrays, accessor entries, post-call source mutation,
per-entry batch validation above the single-document `evaluationDocumentDigest`
limit, malformed non-object mappings, replay deduplication, incomplete coverage,
measured zero, independent model revisions and per-run PR counting. No live GitHub
or database integration test is run for this change.
