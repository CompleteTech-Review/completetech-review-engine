# Migration index availability comparison

`compareMigrationIndexAvailability` is an offline comparison over
caller-normalized before and after PostgreSQL index inventories. The caller
supplies index identities (`schema`, `table`, `name`), explicit boolean
availability flags (`valid` from `pg_index.indisvalid` and `ready` from
`pg_index.indisready`), inventory completeness flags and migration source
coordinates. The helper does not connect to a database, parse SQL, execute
migrations or predict query plans.

Each index is keyed by its exact `(schema, table, name)` tuple, so identically
named tables or indexes in different schemas are compared independently. For
indexes present on both sides with complete inventories and unambiguous
availability flags:

- `valid: true` to `valid: false` emits `index-became-invalid`.
- `ready: true` to `ready: false` emits `index-became-unready`.
- Losing both flags in the same migration emits both diagnostics.

Recovery (`false` to `true`) and unchanged pre-existing problems (`false` to
`false`) are silent. Indexes missing from the after inventory or added in the
after inventory do not produce availability loss diagnostics; index removal and
column order comparisons remain separate helpers.

Incomplete inventories emit `index-availability-inventory-incomplete` and
suppress transition diagnostics. Missing identity fields, missing boolean
availability flags and conflicting duplicate entries emit
`index-availability-inconclusive` diagnostics and suppress affected
comparisons without blocking unrelated resolved indexes. Identical duplicate
entries with matching flags collapse cleanly. Inventories are bounded to 10,000
entries per side and sources are validated and canonically sorted (up to 100
entries). Every result reports `maxEvidenceLevel: static_tool` and carries
migration source coordinates without SQL text.
