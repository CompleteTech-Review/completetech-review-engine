# Offline ModelGuard array item bounds

`compareModelArrayItemBounds` compares explicit numeric constraints on the
items of retained homogeneous arrays in decoded ModelGuard object schemas. It
supports inline `number` and `integer` items with finite `minimum`,
`exclusiveMinimum`, `maximum`, and `exclusiveMaximum` values. Numeric types are
compared as one supported family, matching the scalar numeric bounds helper.
Array length constraints are validated as schema shape but do not participate
in these item diagnostics; their existing comparison remains in the array
schema delta helper.

The comparator reports `tightened-minimum` and `tightened-maximum` when a bound
is added or made stricter. Equal endpoints become stricter when the new bound
is exclusive. Removing or relaxing a bound is ignored. Contradictory intervals
make the whole result inconclusive. Item paths are property path segments
followed by the reserved `$item` segment, which cannot collide with an allowed
property name. Diagnostics are attributed as `model_inferred`.

Nested object properties and unrelated sibling arrays are traversed
independently. Tuple items, references, compositions, unsupported keywords,
incompatible retained item types, malformed schemas, and unsupported primitive
item shapes are inconclusive. Added and removed array properties are ignored.
The decoded graph is bounded to 20,000 visited values, depth 12, 1,000 keys
per object or array elements, and 512 UTF-16 units per string or key; malformed,
cyclic, non-JSON, or oversized graphs throw `invalid or oversized input`.

This offline helper does not validate runtime outputs, resolve schemas, run
inference, or establish full compatibility. Focused Vitest coverage exercises
the supported subset; no model provider, GitHub integration, or live system is
used.
