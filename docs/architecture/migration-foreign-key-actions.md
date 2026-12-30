# Migration foreign key actions

`compareMigrationForeignKeyActions` compares caller-normalized, complete before and
after foreign key inventories for explicit referential action changes on retained
constraints. Entries are keyed by exact, case-sensitive schema, table, constraint name,
ordered local columns, referenced schema, referenced table and ordered referenced
columns. Changes to `ON DELETE` and `ON UPDATE` are reported separately as
`changed-on-delete-action` and `changed-on-update-action`, each with both action values
and the sorted source references.

Only explicit SQL referential actions are accepted: `NO ACTION`, `RESTRICT`, `CASCADE`,
`SET NULL` and `SET DEFAULT`. Unknown defaults, omitted actions, unrecognized strings,
incomplete snapshots, duplicate `(schema, table, constraint)` names within a snapshot,
and retargeted constraints (same schema, table and constraint name across snapshots with
different local columns, column order or referenced target) throw instead of producing
definite changes. Dropped and added constraints are excluded and do not emit
diagnostics. Identifiers must already reflect the database's normalization rules.

Each inventory is limited to 10,000 foreign keys, each composite key to 64 columns with
matching local and referenced lengths and unique local column names, identifiers to 256
characters, source references to 100 unique paths of at most 512 characters and positive
line numbers, and output to 10,000 diagnostics. Diagnostics are sorted by the full
foreign key identity; source references are sorted by path and line. The input is not
mutated and the comparator performs no I/O.

The caller supplies migration source references as context for the comparison. It must
verify that they identify the relevant migration, bind the inventories to the same
authorized review and head, and establish completeness, explicit referential actions
and correct normalization. The helper neither parses SQL nor executes against a
database, and it makes no judgment about actual data loss or migration safety.
Validator provenance is separate from the diagnostic data and sets a maximum evidence
level of `static_tool`; it does not establish that a tool ran or authorize an evidence
assignment.

This standalone helper is not exported or integrated into the runtime or DataGuard
manifest. Runtime and tool-pack owners must establish trusted provenance, pin and
integrate execution, and validate the live path. SQLFluff, sandbox execution, manifest
changes and CI ingestion remain outside this component; the issue's baseline execution
criterion remains open. No live test or CI review was performed.
