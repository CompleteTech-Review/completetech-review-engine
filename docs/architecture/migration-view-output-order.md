# Migration view output order

`compareMigrationViewOutputOrder` checks the ordinal contract of retained public
views by comparing caller-normalized, complete before and after view projection
inventories, keyed by exact, case-sensitive `(schema, view)` pairs.

It reuses the inventory types from `migration-view-output-delta.ts` and
`MigrationSource` from `migration-column-delta.ts`.

For each retained view where the relative order of retained columns is unchanged,
it emits `shifted-outputs` when a retained column moves to a different ordinal:

- `earliestPosition`: the smallest `before` ordinal among displaced columns.
- `displacedColumns`: retained column names that shifted, ordered by their `before`
  ordinal.
- `sources`: validated source coordinates sorted by `(path, line)`.

Safe appends do not trigger a diagnostic. Pure reorders (such as swapped
same-typed columns), pure removals, and type changes are left to
`compareMigrationViewOutputs`. When removals occur alongside an insertion, only
forward shifts (`next.ordinal > before.ordinal`) are reported so left-pulls from
removed columns are not misreported as shifts.

## Input assumptions and bounds

- Both inventories (`before`, `after`) and every view projection must declare
  `complete: true`.
- Within each inventory, `(schema, view)` pairs must be unique.
- Within each view projection, column `name` values must be unique and `ordinal`
  values must be unique positive safe integers.
- Bounds match `migration-view-output-delta.ts`: at most 1,000 views per
  inventory, 1,000 columns per view, 256 characters per identifier or type string,
  and 100 unique source references with paths of at most 512 characters and
  positive safe integer line numbers.
- Empty, whitespace-only, non-string, oversized, or control-character identifiers
  and repeated column names are rejected. Relative dot or parent path segments,
  empty segments, and sparse source arrays are rejected.
- Diagnostics are deterministically sorted by `(schema, view)`, and inputs are
  not mutated. At most one diagnostic is emitted per retained view.

## Scope and limits

- This helper is internal and offline. It is not exported from `@ctr/evidence`'s
  package entrypoint and executes no external tools, SQL parsing, or I/O.
- Provenance reports `validatorVersion: "1.0.0"` and `maxEvidenceLevel: "static_tool"`
  as a ceiling; it does not claim that any external tool, sandbox, or CI job ran.
- The caller is responsible for establishing inventory completeness, accurate
  normalization, authorization, and binding source coordinates to the reviewed head.
