# Migration view column fanout

`compareMigrationViewColumnFanout` traces named view output columns through caller-normalized lineage edges to base columns and reports surviving outputs whose previous lineage reached a removed base column. Each before and after inventory independently supplies a completeness flag, its output columns, and edges from an output to either a base column or another view output. The base-column inventories, explicit renames, and migration source coordinates use the same input rules as `compareMigrationColumns`.

The helper keeps the deterministic shortest witness for each lost base source. A path that is redirected at a projection to a surviving base origin is excluded. Cycles, outputs with no lineage edges, and references without upstream coverage produce `unresolved-view-column-lineage`; unresolved paths are not treated as confirmed lost sources. Duplicate edges, malformed identities, incomplete inventories, and inputs above 10,000 outputs or edges are rejected.

This bounded offline analysis does not parse SQL or infer aliases, joins, expressions, or whether a supplied edge is semantically valid. Callers must normalize lineage and establish complete inventories. Provenance is `static_tool`; the helper is internal to `@ctr/evidence` and has no production wiring. No database or live migration was run.
