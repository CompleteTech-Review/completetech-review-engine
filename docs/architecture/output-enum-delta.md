# Offline ModelGuard output enum delta

`compareOutputEnumDelta` is an internal companion to
[`compareOutputSchemas`](output-schema-delta.md). It examines inline string
`enum` constraints on shared properties of decoded object schemas. The primitive
comparator and its documented subset remain unchanged.

Both schemas must use the supported decoded object shape: an object `type`, a
plain `properties` record, optional `required` names, and primitive property
types. Property schemas may contain `type` and, for string properties, a nonempty
`enum` array of unique strings. References, mixed enum values, duplicate values,
empty enums, extra keywords, and unsupported shapes make the whole comparison
inconclusive; no partial property diagnostics are returned. A missing `enum` is
a valid absent constraint.

For each shared property with at least one enum constraint, the diagnostic gives
counts of values removed and newly admitted. Enum ordering does not matter and
raw values are never returned. When a constraint is removed, the newly admitted
count is `null` because the unconstrained set is not enumerable. When an enum is
added to an unconstrained property, the removed count is `null` for the same
reason. Properties are ordered by UTF-16 code unit order. Identical constraints
produce no diagnostic.

Both result and diagnostic evidence remain `model_inferred`. Inputs use the same
JSON-safety bounds as the primitive comparator: 20,000 visited values, depth 12,
1,000 object keys or array entries, and 512 UTF-16 units per string or key.
Invalid, cyclic, non-JSON, sparse, or oversized input throws
`invalid or oversized input`.

This helper is internal and offline. It does not execute prompts or models,
resolve references, validate runtime output, or infer downstream compatibility.
