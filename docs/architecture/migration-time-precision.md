# Migration time precision

`compareMigrationTimePrecision` compares caller-normalized, complete inventories
of `time` and `timestamp` columns and stays internal to `@ctr/evidence`. It
follows `compareMigrationColumnCapacity` for exact case-sensitive qualified
identity (`schema`, `table`, `column`), source attribution and the static
evidence ceiling.

Only retained columns sharing an exact identity across both inventories are
compared. Columns present on only one side (including dropped, added or renamed
columns) are ignored. For each retained column:

- If the temporal family (`time` vs `timestamp`) or time zone semantics
  (`with-time-zone` vs `without-time-zone`) differ, the helper emits
  `time-precision-incomparable`, even when precision is `null` on one or both
  sides.
- If family and time zone semantics match and either effective precision is
  `null` (representing an unspecified dialect default or otherwise unknown
  precision), the helper emits `time-precision-unknown` identifying the unknown
  side (`before`, `after` or `both`).
- If family and time zone semantics match and both precisions are known, a
  decrease (`after.precision < before.precision`, including reduction to `0`)
  emits `reduced-time-precision` with `observation: 'potential-precision-loss'`.
- Widening and unchanged effective precision (including `0` to `0`) emit no
  diagnostic.

## Supported subset and limits

- Temporal families: `'time'` and `'timestamp'`.
- Time zone semantics: `'with-time-zone'` and `'without-time-zone'`.
- Effective precision: `null` or a safe integer in `0..9` (whole seconds through
  nanoseconds), exported as `MAX_FRACTIONAL_SECOND_PRECISION`.
- Both inventories must be complete (`complete: true`) and contain at most
  10,000 unique column identities.
- Identifiers are limited to 256 characters without ASCII control characters.
- Source references are limited to 100 unique relative path and positive line
  number pairs, with paths of at most 512 characters matching `[A-Za-z0-9_./-]+`
  and no empty, `.` or `..` segments.
- Incomplete, malformed, duplicate or oversized input throws. Diagnostics are
  sorted by exact column identity and carry the sorted source references. Inputs
  are not mutated and the helper performs no I/O.

## Limitations and evidence ceiling

The caller supplies normalized inventories, effective precisions and migration
source references and remains responsible for their accuracy, completeness and
relevance. This helper does not infer dialect defaults, parse SQL, execute
migrations, inspect stored rows, predict rounding or truncation behavior, or
claim actual data loss or migration safety. Provenance records a maximum
evidence level of `static_tool`; it does not prove that any tool ran. This
standalone helper is not wired into shared package exports, sandbox activation,
manifests or UI.
