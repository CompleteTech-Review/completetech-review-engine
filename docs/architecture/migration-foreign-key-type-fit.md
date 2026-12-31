# Migration foreign key type fit

`compareMigrationForeignKeyTypeFit` compares caller-normalized before and after foreign
key inventories to find column pairs on surviving foreign keys that were compatible
before a change and become incompatible after it. Entries are keyed by exact,
case-sensitive schema, table and constraint name, and are compared position by position
only when both revisions establish the exact same ordered referencing columns, referenced
schema, referenced table and ordered referenced columns.

## Explicit type compatibility mapping requirement

Type compatibility is determined strictly from the caller-supplied
`typeCompatibilityGroups` mapping (`Record<string, string>`), which maps each normalized
type name to a compatibility group identifier. Two column types are considered compatible
if and only if both names exist as own keys in `typeCompatibilityGroups` and map to the
exact same group string.

This comparator does **not** infer database casts, implicit coercions, type aliases or
even equality of identical unmapped type names. Callers must provide the complete
mapping for their target database dialect and normalization rules:

- Map genuine aliases (for example, `integer` and `int4`) to the same group when the
  target database treats them as compatible.
- Omit any type whose compatibility cannot be established; missing group data marks the
  result `inconclusive` (`missing-type-group`) instead of guessing.
- Inherited prototype keys (such as `toString`) are never consulted.

## Output and inconclusive states

When a surviving foreign key column pair is unambiguous and all four type names
(`before` and `after`, referencing and referenced) resolve to known groups:

- `beforeCompatible && !afterCompatible` emits a `foreign-key-type-incompatible`
  diagnostic preserving the foreign key identity, the zero-indexed `position`, both
  column names, both revisions' types and groups, and sorted source references.
- Compatible alias changes, unrelated type changes where both sides remain in matching
  groups, pre-existing mismatches and repaired mismatches do not emit diagnostics.
- Dropped and added foreign keys are ignored.

The comparator returns `conclusive: false` with structured `inconclusive` entries for:

- `incomplete-inventory`: either `before.complete` or `after.complete` is `false` (no
  diagnostics are emitted).
- `ambiguous-identity`: duplicate `(schema, table, constraint)` entries within a
  snapshot, or a surviving constraint whose ordered local columns, referenced schema,
  referenced table or ordered referenced columns changed between revisions.
- `missing-type-group`: any type name on a surviving column pair is absent from
  `typeCompatibilityGroups`.

## Bounds and validation

Malformed structures and unbounded inputs are rejected:

- Each inventory is limited to 10,000 foreign keys.
- Each composite key is limited to 1..64 columns with unique referencing column names and
  matching arity across `columns`, `referencedColumns`, `columnTypes` and
  `referencedColumnTypes`.
- `typeCompatibilityGroups` is limited to 10,000 entries.
- Identifiers, type names and group identifiers must be non-empty trimmed strings of at
  most 256 characters with no control characters.
- Source references are limited to 1..100 unique `(path, line)` pairs with safe relative
  paths of at most 512 characters and positive safe integer line numbers.
- Output is limited to 10,000 diagnostics and 10,000 inconclusive entries.
- Sparse arrays are rejected. Inputs are never mutated and no I/O is performed.

Diagnostics and inconclusive entries are sorted deterministically by foreign key
identity and position; source references are sorted by path and line.

## Provenance and limits

Validator provenance is returned separately from diagnostics and sets a maximum evidence
level of `static_tool`. It does not execute SQL, parse migration files, modify
migrations or prove that a tool ran against a live database.

This standalone helper is not exported or integrated into the runtime or DataGuard
manifest. Runtime and tool-pack owners must establish trusted provenance, pin and
integrate execution, supply authoritative dialect mappings and validate the live path.
SQLFluff, sandbox execution, manifest changes and CI ingestion remain outside this
component; the issue's baseline execution criterion remains open. No live test or CI
review was performed.
