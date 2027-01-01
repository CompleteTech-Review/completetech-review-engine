# Migration column time zone

`compareMigrationColumnTimeZone` compares caller-normalized, complete
inventories of `time` and `timestamp` columns for explicit time zone semantics
changes and stays internal to `@ctr/evidence`. It reuses the exact
case-sensitive qualified identity (`schema`, `table`, `column`), source
attribution conventions and static evidence ceiling from
`compareMigrationTimePrecision`.

For every column identity appearing in either snapshot (ordered
lexicographically by `schema`, `table`, `column`):

- If a column is present on only one side, the helper emits
  `time-zone-column-missing` with `side: 'before'` (absent before) or
  `side: 'after'` (absent after).
- If `family` or `timeZone` is `null` on either or both sides, the helper emits
  `time-zone-type-unknown` identifying the unknown side (`before`, `after` or
  `both`) and preserving the caller-provided metadata on both sides.
- If both sides have known families and they differ (`time` vs `timestamp`),
  the helper emits `time-zone-family-incompatible`.
- If both sides share the same temporal family and their explicit time zone
  semantics differ (`with-time-zone` vs `without-time-zone` in either
  direction), the helper emits `time-zone-semantics-changed` with:
  - `direction`: `'added-time-zone'` or `'removed-time-zone'`,
  - `before` and `after` zone semantics and effective precision (`0..9` or
    `null`),
  - `precisionChanged`: `true` if both precisions are known and differ,
    `false` if both are known and equal, or `null` if either is unknown,
  - `observation: 'potential-zone-semantics-change'`.
- If family and explicit time zone semantics match (including precision-only
  edits), no diagnostic is emitted.

## Supported subset and limits

- Temporal families: `'time'`, `'timestamp'`, or `null` (unknown).
- Time zone semantics: `'with-time-zone'`, `'without-time-zone'`, or `null`
  (unknown).
- Optional effective precision: omitted, `null`, or a safe integer in `0..9`
  (`MAX_FRACTIONAL_SECOND_PRECISION`).
- Both inventories must be complete (`complete: true`) and contain at most
  10,000 unique column identities.
- Identifiers are limited to 256 characters without ASCII control characters.
- Source references are limited to 100 unique relative path and positive line
  number pairs, with paths of at most 512 characters matching `[A-Za-z0-9_./-]+`
  and no empty, `.` or `..` segments.
- Incomplete, malformed, duplicate or oversized input throws. Diagnostics and
  source references are sorted deterministically. Inputs are not mutated and
  the helper performs no I/O or external reads.

## Assumptions, limitations and evidence ceiling

The caller supplies normalized inventories, temporal families, explicit zone
semantics, optional precisions and migration source references and remains
responsible for their accuracy, completeness and relevance. This helper does not
parse SQL, assume a server or session timezone, predict converted timestamp
values, detect implicit dialect defaults, execute migrations, inspect stored
rows, or claim actual data loss or migration safety. Provenance records a
maximum evidence level of `static_tool`; it does not prove that any tool ran.
This standalone helper is not wired into shared package exports, sandbox
activation, manifests or UI.
