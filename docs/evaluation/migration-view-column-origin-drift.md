# Migration view column origin drift

`compareMigrationViewColumnOriginDrift` compares caller-normalized, complete before and after inventories for retained public views. It reports an output when its name, ordinal, and type remain fixed but its explicit direct source changes. A finding includes both source column origins and each projection's migration source coordinate.

Source identity uses relation kind and stable relation ID plus stable column ID. Schema and relation or column names are retained for explanation, but do not define identity; relation and column renames that preserve IDs therefore remain clean. Identical names in different schemas still differ when their stable identities differ.

Computed and unresolved origins are inconclusive. A shape change and a reorder alone are not origin-drift findings. The helper consumes normalized metadata and does not parse SQL, resolve ambiguous joins, run migrations, or inspect row values.

## Input bounds

Both inventories and every projection must be complete. Each inventory has at most 1,000 views and each view has at most 1,000 uniquely named outputs with unique positive safe integer ordinals. Identifiers and types are nonempty, control-free strings of at most 256 characters. Each projection carries a validated migration source path (at most 512 characters) and positive safe integer line number. Invalid or ambiguous duplicate output identity is rejected. Findings are sorted by view schema, view name, ordinal, then output name; inputs are not mutated.

This is an internal offline static-tool helper. Its provenance ceiling does not claim external tooling or CI ran. Callers remain responsible for complete and accurate normalized lineage and migration source binding.
