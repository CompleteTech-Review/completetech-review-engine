# Migration view output delta

`compareMigrationViewOutputs` compares caller-normalized, complete before and after
public view projection inventories for retained views, keyed by exact,
case-sensitive schema and view names.

For each retained view it reports:

- `removed-output`: an output column name present in `before` is missing from `after`,
  including its `previousOrdinal`.
- `type-changed`: a retained output column's normalized `type` string changed.
- `reordered-outputs`: the relative order of retained output columns (sorted by
  `ordinal`) changed between `before` and `after`, with `previousOrder` and
  `nextOrder`.

Simple insertions (appended, prepended or inserted in the middle) and removals do
not trigger `reordered-outputs` as long as the retained columns keep the same
relative order. Added and dropped views are ignored by this comparator.

## Input assumptions and bounds

- Both inventories (`before`, `after`) and every view projection must declare
  `complete: true`.
- Within each inventory, `(schema, view)` pairs must be unique.
- Within each view projection, column `name` values must be unique and `ordinal`
  values must be unique positive safe integers.
- Bounds: at most 1,000 views per inventory, 1,000 columns per view, 256 characters
  per identifier or type string, and 100 unique source references with paths of at
  most 512 characters and positive safe integer line numbers.
- Control characters and empty/whitespace-only strings are rejected. Relative parent
  or dot path segments (`..`, `.`), empty segments, and sparse source arrays are
  rejected.
- Diagnostics are deterministically sorted by `(schema, view)`, diagnostic kind
  (`removed-output`, `type-changed`, `reordered-outputs`), and column name. Source
  references are sorted by `(path, line)`. Inputs are not mutated.

## Scope and limits

- This helper is internal and offline. It is not exported from `@ctr/evidence`'s
  package entrypoint and executes no tools or I/O.
- It accepts and returns source coordinates only; it does not accept, store, or
  return SQL text.
- It excludes base table analysis, view renames, query semantics, row-level behavior,
  and database-specific type compatibility/widening rules. Type comparison is exact
  string equality on caller-normalized type names.
- The caller is responsible for establishing inventory completeness, accurate
  normalization, authorization, and binding source coordinates to the reviewed head.
- Provenance reports `validatorVersion: "1.0.0"` and `maxEvidenceLevel: "static_tool"`
  as a ceiling; it does not claim that any external tool, sandbox, or CI job ran.
