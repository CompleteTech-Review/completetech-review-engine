# ModelGuard disjoint finite output domains

`compareModelOutputDisjointEnums` is an internal, bounded, offline comparison of
finite primitive value domains on retained required properties in decoded
ModelGuard object schemas. It reports a path only when both effective finite
domains are known and have no value in common. Diagnostics include each domain's
count and never copy literal contents. A partial overlap produces no diagnostic.

## Accepted subset and semantics

Objects may contain only `type: 'object'`, `properties`, and an optional
`required` list of unique declared property names. Nested objects follow the
same shape. Primitive leaves may use one explicitly supported primitive type
(`string`, `number`, `integer`, `boolean`, or `null`), `const`, and/or a nonempty
`enum` of unique JSON primitive values. `const` and `enum` are intersected, and
the result is intersected with the declared type. `integer` accepts only
integral numeric values; `number` accepts all finite JSON numbers. Type identity
is preserved, so a number and its string representation are distinct values.

Only properties required at every object level in both revisions are compared.
Making a field or any parent optional excludes its descendants. A field must
have a finite constraint on both sides; unconstrained domains are not treated as
finite. Identical and partly overlapping domains do not produce diagnostics.
Output order is deterministic by property path segments.

## Bounds, evidence, and limitations

Inputs use the existing output schema bounds: 20,000 visited nodes, depth 12,
width 1,000, and 512 UTF-16 units per string or key. Property names must match
`/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/`. Invalid, cyclic, non-JSON, sparse, or
oversized input returns one `inconclusive` diagnostic. Unsupported keywords,
references, composed schemas (`allOf`, `anyOf`, `oneOf`, `not`), union types,
non-primitive finite values, duplicate or empty enums, and a finite constraint
whose intersection with its declared type is empty also make the whole result
inconclusive without partial findings.

The result is versioned `model_inferred` evidence. It performs no model
invocation, reference resolution, runtime validation, or automatic compatibility
decision. It describes only disjoint finite literal sets in this supported
subset and does not establish that either schema is enforced in production.
