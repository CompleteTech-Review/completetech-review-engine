# Migration ordinary index removal comparison

`compareMigrationIndexRemovals` is an offline comparison over caller-normalized
before and after inventories. The caller supplies the table identities, index
metadata, completeness flags and migration source coordinates. The helper does
not connect to a database, parse SQL, execute migrations or inspect query plans.

For ordinary non-unique indexes on tables present in both inventories, coverage
identity is the qualified table (schema and table), access method and ordered
key-column identities. Index names are ignored, so a pure rename is silent. A
removal is reported only when no after-index retains the same coverage identity;
duplicate indexes therefore do not produce a finding while one equivalent index
remains. Reordered keys and a changed access method have different identities.
Indexes on tables removed by the migration are outside this comparison.

Unique indexes and primary-key indexes are not removal candidates. A resolved
unique or primary index after the migration still retains the same coverage, so
replacing an ordinary index with a unique index on the same table, method and
ordered keys does not report a removal. Partial indexes, expression keys and
indexes with missing table, method or key-column identities produce
`index-comparison-inconclusive` diagnostics. When an unsupported index identifies
its table, findings for that table are suppressed; unresolved table identity
suppresses removal findings across the inventory. An incomplete snapshot produces
an `index-inventory-incomplete` diagnostic and no removal findings. Each result
includes migration source references and `maxEvidenceLevel: static_tool`, in line
with DataGuard's offline evidence ceiling. This structural result does not claim
a measured performance regression or establish that a migration ran.
