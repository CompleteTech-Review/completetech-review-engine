# Migration primary key comparison

`compareMigrationPrimaryKeyDelta` compares caller-normalized primary key declarations
from complete before and after schema inventories. It matches retained tables by
exact, case-sensitive schema and table identity, reports a removed key or changed
column membership, and ignores tables absent from either inventory. Constraint names
and column ordering do not affect membership, so renames and reorderings are not
reported as changes.

Unsupported expressions, unresolved identities, duplicate key columns and multiple
primary key declarations for one table produce inconclusive diagnostics. A
table-specific inconclusive declaration prevents a conclusion for that table; an
unresolved identity without a table context prevents conclusions globally. An
incomplete inventory produces an inventory diagnostic and no membership findings.
Diagnostic and source ordering is deterministic.

The caller supplies normalized table and key inventories, completeness claims and
migration source references. This internal helper reuses `MigrationSource` from the
migration column comparison module. It does not parse SQL, execute migrations,
inspect rows or infer actual data loss. Provenance caps the evidence at `static_tool`
and does not prove that a tool ran or validate caller-supplied source attribution.
It is not exported from `@ctr/evidence`, connected to DataGuard runtime, or used to
change sandbox execution.
