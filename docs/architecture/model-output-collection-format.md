# Offline ModelGuard output collection formats

`compareModelOutputCollectionFormat` compares explicit `format` annotations on
the string items of retained homogeneous arrays in decoded ModelGuard object
schemas. Property paths are stored as segments, with the reserved `$item`
segment appended for an array item. A dotted property name remains one segment,
so arrays with the same leaf name under different parents stay distinct.

The helper reports `lost-format` when an item's prior explicit format is
removed and `replaced-format` when it is changed to another explicit format.
It ignores added formats, unchanged formats, non-string arrays and array length
constraints. It does not assert that a validator enforces a format: enforcement
depends on the validator and its configuration. Results and diagnostics remain
`model_inferred`.

Retained arrays with missing item declarations, tuple items, references,
compositions, unsupported schema keywords or uncertain changes to the array/item
shape make the comparison inconclusive without partial diagnostics. The helper
accepts schemas without a declared dialect and a narrow set of JSON Schema
dialect identifiers; other dialects are inconclusive. The decoded graph is
bounded to 20,000 visited values, depth 12, 1,000 keys per object or array
elements, and 512 UTF-16 units per string or key. Malformed, cyclic, non-JSON or
oversized graphs throw `invalid or oversized input`.

This offline helper does not validate generated content, resolve references,
call models or establish full schema compatibility. Focused Vitest coverage
exercises the supported subset; it does not use a provider or live system.
