# Migration foreign key SET DEFAULT conflicts

`analyzeMigrationForeignKeySetDefault` compares caller-normalized, complete before
and after table, column and foreign key inventories. It reports a retained foreign
key column when `ON DELETE SET DEFAULT` is active after the migration and the
column has a known NULL effective default while remaining non-nullable. A finding
is emitted only when this exact combination was not already present before the
migration. The diagnostic identifies the full schema-qualified constraint, action,
column and sorted migration source references.

The supported affected-column subset is `onDeleteColumns` on `ON DELETE SET
DEFAULT`; when omitted, all local foreign key columns are affected. Every subset
member must name a distinct local column. `ON UPDATE SET DEFAULT` is not analyzed.
Composite keys are handled per local column, so an unaffected sibling does not
produce a finding. Changed defaults, nullability and delete actions are compared
through their complete before and after inventories. Added or removed constraints
do not produce findings; retargeting a retained constraint is rejected.

The caller supplies an effective default of `null`, `non-null` or `unknown` for
each column. Unknown defaults and tables whose trigger effects are not known cannot
produce a definite finding. Both snapshots must include complete table metadata,
column metadata and referential actions. The helper does not parse or execute SQL,
infer target rows, evaluate expressions, or infer effects from triggers. It cannot
prove runtime behavior beyond the caller-supplied normalized metadata.

Inventories and output are bounded at 10,000 entries, foreign keys contain at most
64 ordered column pairs, identifiers are at most 256 characters, and source lists
contain at most 100 unique migration locations. Diagnostics sort deterministically
by foreign key identity and column; source locations sort by path and line. The
input is not mutated and the helper performs no I/O. Provenance has a maximum
evidence level of `static_tool`; this is not proof a tool ran or authorization to
assign evidence.

This helper remains internal and offline. Runtime wiring, shared exports and
evidence ceilings are unchanged. Runtime and tool-pack owners must establish
trusted inventory provenance, integrate execution and validate the live path.
No live test or CI review was performed.
