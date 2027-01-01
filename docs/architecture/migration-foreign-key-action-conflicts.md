# Migration foreign key action conflicts

`compareMigrationForeignKeyActionConflicts` compares caller-normalized before and after
foreign key inventories to detect pairs of constraints on the same child table with
identical ordered child and parent column mappings whose `ON DELETE` actions express
competing intent: one constraint specifies `CASCADE` while another specifies `SET NULL`
or `SET DEFAULT`. Each newly introduced conflict is reported as
`conflicting-on-delete-actions` with the shared mapping, both conflicting declarations
(`[cascade, retaining]`), and sorted migration source references.

Entries are grouped by exact, case-sensitive child schema, child table, ordered child
columns, referenced schema, referenced table, and ordered referenced columns. Different
schemas and swapped column orderings are treated as distinct mappings. Self-referencing
foreign keys (`schema === referencedSchema` and `table === referencedTable`) are handled
the same way as any other mapping. Equivalent action pairs (`CASCADE`/`CASCADE`,
`SET NULL`/`SET NULL`, `SET DEFAULT`/`SET DEFAULT`), `SET NULL`/`SET DEFAULT`, and
pairs involving `NO ACTION` or `RESTRICT` are not reported. Only `ON DELETE` actions
are compared for conflicts; `ON UPDATE` is still validated as an explicit SQL
referential action.

Pre-existing conflict pairs on the same mapping are suppressed. Exact pairs matching on
`(cascade constraint, retaining constraint, retaining action)` are suppressed first. Any
remaining unmatched `before` pairs suppress unmatched `after` pairs with the same
retaining action so that constraint renames do not trigger false positives, while newly
added conflicting declarations beyond the pre-existing count are still reported.

If either the `before` or `after` inventory has `complete: false`, the comparison
returns `conclusive: false` with a `foreign-key-action-conflict-inventory-incomplete`
diagnostic naming the incomplete side (`before`, `after`, or `both`) instead of
throwing or emitting partial conflicts. Malformed inputs, duplicate
`(schema, table, constraint)` identities within a snapshot, invalid or missing explicit
referential actions, and invalid source references throw.

Each inventory is limited to 10,000 foreign keys, each composite key to 64 columns with
matching local and referenced lengths and unique local column names, identifiers to 256
characters, source references to 100 unique paths of at most 512 characters and positive
line numbers, and conflict pairs per mapping and total output to 10,000 diagnostics.
Diagnostics are sorted deterministically by mapping key, cascading constraint name, and
retaining constraint name. The input is not mutated and the comparator performs no I/O.

## Limits

This helper reports competing declared intent only. It does not predict database
trigger or constraint execution ordering, does not parse or execute SQL, and makes no
judgment about runtime data loss or migration safety. The caller must supply normalized
inventories, establish completeness, verify source references, and bind both snapshots
to the same authorized review and head. Validator provenance is separate from diagnostic
data and sets a maximum evidence level of `static_tool`; it does not establish that a
tool ran or authorize an evidence assignment.

This standalone helper is internal to `packages/evidence/src/migration-foreign-key-action-conflicts.ts`.
Package exports, the DataGuard manifest, and live execution are unchanged. SQLFluff,
sandbox execution, manifest changes, and CI ingestion remain outside this component; the
issue's baseline execution criterion remains open. No live test or CI review was
performed.
