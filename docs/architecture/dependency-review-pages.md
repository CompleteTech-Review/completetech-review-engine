# Dependency review paged reader

`readDependencyReviewPages` is an internal reader for SupplyShield that collects
already decoded dependency comparison pages against an authorized repository,
base SHA and head SHA binding, then passes the accumulated records through
`normalizeDependencyReviewDelta`.

## Snapshot and bounds

- The trusted comparison binding is copied and validated before the first reader
  call, so malformed requests fail without calling the reader and later caller
  mutations cannot change the binding.
- Each page's `binding` must exactly match the trusted repository, base SHA and
  head SHA.
- Before advancing to the next cursor, the reader snapshots the page array and
  copies each decoded change record's fields, so injected readers may safely
  reuse buffers between calls.
- The reader enforces three fixed bounds:
  - at most `100` pages (`DEPENDENCY_REVIEW_MAX_PAGES`), including the initial
    read,
  - opaque non-empty continuation cursors of at most `1024` characters
    (`DEPENDENCY_REVIEW_MAX_CURSOR_LENGTH`),
  - at most `10,000` raw change records across all pages before deduplication
    (`DEPENDENCY_REVIEW_MAX_RECORDS`), checked before traversing or copying a
    page's records.

## Incomplete versus rejected inputs

Only explicit terminal coverage (`complete: true` with `nextCursor: null`)
produces a normalized result with `complete: true`.

The reader returns an incomplete delta (`complete: false`) with all valid
records collected so far when:

- a page omits terminal confirmation (`complete: false` with `nextCursor: null`),
- a page mixes terminal confirmation with a continuation (`complete: true` with a
  non-null `nextCursor`),
- a continuation cursor repeats (cursor cycle),
- the `100`-page budget is exhausted without explicit terminal coverage (an
  explicit terminal confirmation on the 100th page remains complete), or
- an injected `readPage` call fails (initial or after partial success).

The reader rejects by throwing `invalid dependency review input` when:

- the request, `readPage` callback, or trusted binding is malformed,
- a page envelope or change entry is malformed,
- a page or change mismatches the authorized repository, base SHA or head SHA,
- a continuation cursor is empty or exceeds `1024` characters,
- accumulated raw record count exceeds `10,000` before deduplication, or
- `normalizeDependencyReviewDelta` rejects any record or conflicting duplicate
  identity across pages.

## Scope

This is an internal module beside `dependency-review-delta.ts` and is not
exported from the `@ctr/evidence` entry point. It performs no network transport,
scanner execution, external wire payload parsing, or advisory judgment.
