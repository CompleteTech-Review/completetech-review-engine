# Migration column collation

`compareMigrationColumnCollations` compares caller-normalized, complete migration
snapshots of text column collations. It matches exact, case-sensitive schema,
table and column identities and reports a diagnostic whenever a known effective
collation changes to a different known collation name.

## Resolution and matching

Each column entry may supply an explicit `collation` name. When `collation` is
`null` or omitted, the column inherits the snapshot's optional
`defaultCollation`. If both the column collation and the snapshot default are
`null` or omitted, the effective collation is `unresolved`.

- Identical effective collation names produce no diagnostic, including when one
  side is explicit and the other side resolves to the same name via
  `defaultCollation`.
- A changed `defaultCollation` reports `column-collation-changed` for every
  shared column that inherits the default, without affecting columns that carry
  an explicit override.
- Collation names are compared strictly by exact string equality; the helper
  never guesses equivalence from casing, hyphens or naming conventions (for
  example, `utf8` vs `UTF-8` or `en-US` vs `en_US`).
- Unresolved inherited defaults remain distinct from known values and emit
  `column-collation-unresolved` with `side` set to `before`, `after` or `both`.
  Any known side is preserved alongside the diagnostic.
- Columns present on only one side are ignored. Schema qualifiers and supplied
  migration source references are preserved verbatim on diagnostics.

## Input bounds and determinism

Both snapshots must declare `complete: true`. Incomplete, malformed, duplicate
or oversized inputs throw. Each snapshot accepts at most 10,000 columns. Schema,
table, column and collation strings must be non-empty after trimming, at most
256 characters long and free of ASCII control characters. Source references are
bounded to between 1 and 100 unique `{ path, line }` pairs, with relative safe
paths of at most 512 characters and positive safe integer line numbers.

Diagnostics are sorted deterministically by exact `(schema, table, column)`
tuple, and source references are sorted by `(path, line)`. Inputs are never
mutated.

## Limits

This is an internal, offline helper with no shared package export, no I/O and no
tool execution. The caller is responsible for normalizing snapshots, resolving
inherited defaults and providing accurate source locations. The helper does not
parse SQL, infer runtime sorting or comparison outcomes, inspect live data or
establish whether a migration is safe.

Provenance declares `maxEvidenceLevel: 'static_tool'` as a ceiling only; it does
not prove that any tool ran or that CI executed. Integration with DataGuard
manifests, sandboxed tool-pack execution and trusted provenance remains open.
