# Migration partition routing

`compareMigrationPartitionRouting` compares complete, caller-normalized range-partition
inventories for one unchanged parent table and one integer partition key. It remains
internal to `@ctr/evidence` and performs no SQL parsing, SQL execution, migration
generation, or live catalog queries.

Gap and overlap checks alone miss cases where an adjacent partition boundary moves left
or right while the overall domain remains continuously covered. Using bounded half-open
intervals (`[lowerInclusive, upperExclusive)`) with safe JavaScript integer endpoints
and a sorted coordinate sweep, the helper detects exact intervals whose routing target
changed between surviving child tables and reports the previous child identity, next
child identity, and caller-supplied migration source locations.

Every other change or ambiguity is kept distinct from proven reassignment:

- **Additions outside the old domain** emit `partition-added`.
- **Missing coverage** emits `partition-gap`.
- **Non-surviving child replacements** (where the previous or next child table does not
  appear in both inventories) emit `inconclusive` with `reason: 'non-surviving-child'`.
- **Overlapping partitions** emit `inconclusive` with `reason: 'overlapping-partitions'`
  and the overlapping child identities instead of reassignment diagnostics.
- **Default partitions** emit `inconclusive` with `reason: 'default-partition-present'`
  because unbounded fallback routing cannot be proven from bounded intervals alone.
- **Ambiguous duplicate child identities** within either inventory emit `inconclusive`
  with `reason: 'ambiguous-child-identity'`.
- **Incomplete inventories, changed parent tables, or changed partition keys** emit
  `inconclusive` results with the corresponding reason.

Schema, table, child, and partition key comparisons are exact and case-sensitive.
Identical coverage supplied in different input order produces no diagnostics, and
touching intervals represent continuous coverage. Input arrays are not mutated.

## Important limitation

Routing changes reflect differences between caller-normalized partition bounds only. A
`partition-reassigned` diagnostic **does not prove that any stored rows were moved,
rewritten, dropped, or migrated**, nor does it prove that any database test, migration
dry-run, or live catalog check executed. Provenance sets `maxEvidenceLevel` to
`static_tool`; it records the maximum evidence level this helper can support, not that
an external tool ran.
