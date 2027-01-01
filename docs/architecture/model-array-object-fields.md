# ModelGuard array object field comparison

`compareModelArrayObjectFields` compares decoded object schemas whose declared
properties are top-level arrays with inline object item schemas. For each array
property retained as an object-item array in both revisions, it delegates item
field comparison to `compareModelNestedOutputSchemas`. Removed required item
fields, required fields made optional, and changed primitive leaves are
reported. Diagnostics retain path segments, prefixed with the array property
and the explicit `items` boundary; punctuation in a property name remains part
of that single segment.

Primitive items, mixed item kinds, tuples, references, compositions, unsupported
keywords, malformed schemas, and mismatched item shapes produce one
`inconclusive` diagnostic. Added or removed arrays and unchanged item schemas
produce no diagnostics. All results remain `model_inferred`; comparison does
not invoke a model, resolve references, validate runtime outputs, or change
schema enforcement.

The two decoded inputs share a 20,000-value traversal budget, with maximum depth
12, maximum width 1,000, and maximum string or key length 512 UTF-16 units.
Cycles, non-JSON values, and oversized inputs produce `inconclusive`.
Verification is offline and limited to the focused comparator suite and
`@ctr/evidence` typecheck; no provider, GitHub, or live-system behavior is
exercised.
