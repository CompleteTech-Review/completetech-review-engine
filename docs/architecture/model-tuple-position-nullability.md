# Model output tuple position nullability

`compareModelTuplePositionNullability` is an internal, offline comparator for decoded
JSON Schema output shapes. It reports `removed-null-alternative` when a retained
`prefixItems` position has the same non-null primitive type before and after, but the
after schema no longer admits `null`. Paths include every containing property and the
zero-based tuple slot, so identical property names in separate objects stay distinct.

The accepted subset is Draft 2020-12 with an explicit root `$schema`. Schemas may be
objects with `properties`, explicit tuples with nonempty `prefixItems` and boolean
`items`, or primitive leaves. A leaf type may be a supported primitive string or a
two-element primitive type union containing exactly one `null`; a one-element array
is accepted as the corresponding non-null primitive. Union order does not matter.
References, composition, annotations, other schema keywords, malformed schemas and
inputs beyond traversal limits produce an inconclusive result without echoing input.

Only positions retained at the same slot and with the same underlying primitive type
are compared. Added and removed slots are outside this nullability comparison. Object
`required` membership is validated but not compared: property presence and acceptance
of a null value are separate dimensions. A changed primitive type does not produce a
nullability finding. The comparator is bounded by node, depth, width and string-size
limits and reports only `model_inferred` evidence. Its output does not establish that
any model emitted invalid data or that a runtime validator ran.
