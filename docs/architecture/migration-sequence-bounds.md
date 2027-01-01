# Migration sequence bounds

`analyzeMigrationSequenceBounds` compares complete caller-decoded PostgreSQL
sequence inventories and settings. Sequences are identified by exact,
case-sensitive schema and name. Explicit renames must stay in the same schema,
refer to inventory entries on both sides, and map one-to-one. Renames are never
inferred.

Each setting observation includes the signed increment, minimum, maximum, start,
cache and cycle flag. Integer fields must be canonical signed decimal strings in
PostgreSQL's signed 64-bit range; arithmetic uses `BigInt`, so comparison does not
round values through JavaScript numbers. With an unchanged nonzero increment,
ascending sequences report a reduced maximum and descending sequences report a
raised minimum. Any cycle flag change is reported separately. Widened bounds do
not produce a bound reduction finding.

Missing, malformed or out-of-range settings produce the fixed
`sequence-settings-inconclusive` diagnostic with the relevant migration source
locations. Changes to increment, start, cache, or the bound unrelated to the
sequence direction are also inconclusive. A changed increment cannot establish a
like-for-like capacity comparison, including a direction change. Incomplete or
duplicate inventories and structurally invalid inputs throw rather than produce
potentially misleading results. Diagnostics sort by the original schema-qualified
identity; source locations sort by path and line.

This is a static configuration comparison. It does not connect to a database,
execute DDL, apply automatic fixes, inspect sequence `last_value`/`is_called`, or
prove remaining capacity or duplicate-key outcomes. Those depend on live state and
must be assessed with an authorized database review. Caller-provided inventory
completeness, decoded settings, source relevance and rename accuracy are not
authenticated here. Provenance is `static_tool` and does not prove an external
tool ran.
