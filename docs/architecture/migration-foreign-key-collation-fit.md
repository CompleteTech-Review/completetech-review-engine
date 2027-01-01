# Migration foreign key collation fit

`compareMigrationForeignKeyCollationFit` compares caller-normalized before and after
foreign key inventories to find column pairs on retained foreign keys whose explicitly
supplied collation compatibility groups were compatible before a change and become
incompatible after it. Following `migration-foreign-key-type-fit`, entries are keyed by
exact, case-sensitive schema, table and constraint name, and are compared position by
position only when both revisions preserve the exact same ordered referencing columns,
referenced schema, referenced table and ordered referenced columns.

## Explicit collation compatibility group requirement

Compatibility is determined strictly from caller-supplied
`collationCompatibilityGroups` entries (`{ collation, group }`). Two column collations
are considered compatible if and only if both names resolve unambiguously to the exact
same compatibility group identifier.

This comparator does **not** execute SQL, assume database-specific collation rules, or
infer incompatibility from distinct collation names alone:

- Distinct collation names mapped to the same group (aliases) are treated as compatible.
- Identical duplicate entries for the same collation and group are accepted.
- Missing group data for any collation on a retained column pair marks that pair
  `inconclusive` (`missing-collation-group`) instead of guessing.
- Conflicting group data (the same collation mapped to more than one distinct group)
  marks affected retained pairs `inconclusive` (`conflicting-collation-group`).
- Inherited prototype names (such as `toString`) are never consulted.

## Output and inconclusive states

When a retained foreign key column pair is unambiguous and all four collation names
(`before` and `after`, referencing and referenced) resolve unambiguously to known
groups:

- `beforeCompatible && !afterCompatible` emits a `foreign-key-collation-incompatible`
  diagnostic preserving the foreign key identity (schema, table, constraint, ordered
  columns, referenced schema, referenced table and ordered referenced columns), the
  zero-indexed `position`, both column names, both revisions' collations and groups, and
  sorted source references.
- Equivalent alias changes, both sides changing together to matching groups,
  pre-existing mismatches and repaired mismatches do not emit diagnostics.
- Dropped and added foreign keys are ignored.

The comparator returns `conclusive: false` with structured `inconclusive` entries for:

- `incomplete-inventory`: either `before.complete` or `after.complete` is `false` (no
  diagnostics are emitted).
- `ambiguous-identity`: duplicate `(schema, table, constraint)` entries within a
  snapshot, or a retained constraint whose ordered local columns, referenced schema,
  referenced table or ordered referenced columns changed between revisions.
- `missing-collation-group`: any collation name on a retained column pair has no entry
  in `collationCompatibilityGroups`.
- `conflicting-collation-group`: any collation name on a retained column pair maps to
  more than one distinct group in `collationCompatibilityGroups`.

## Bounds and validation

Malformed structures and unbounded inputs are rejected:

- Each inventory is limited to 10,000 foreign keys.
- Each composite key is limited to 1..64 columns with unique referencing column names and
  matching arity across `columns`, `referencedColumns`, `columnCollations` and
  `referencedColumnCollations`.
- `collationCompatibilityGroups` is limited to 10,000 entries.
- Identifiers, collation names and group identifiers must be non-empty trimmed strings of
  at most 256 characters with no control characters.
- Source references are limited to 1..100 unique `(path, line)` pairs with safe relative
  paths of at most 512 characters and positive safe integer line numbers.
- Output is limited to 10,000 diagnostics and 10,000 inconclusive entries.
- Sparse arrays are rejected. Inputs are never mutated and no I/O is performed.

Diagnostics and inconclusive entries are sorted deterministically by foreign key
identity, position and reason code; source references are sorted by path and line.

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
