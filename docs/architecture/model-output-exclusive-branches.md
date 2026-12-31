# ModelGuard exclusive branch comparison

`compareModelOutputExclusiveBranches` compares two decoded schemas whose root is
exactly one `oneOf` or `anyOf` with one or more inline object alternatives. Each
alternative may contain only `type: object`, a `properties` map with scalar
`string`, `number`, `integer`, `boolean`, or `null` constraints, and an optional
`required` list. Branches are open to undeclared properties. References,
additional property rules, nested values, composition, and other schema
keywords are unsupported and produce one `inconclusive` diagnostic.

For `oneOf` to `anyOf`, the helper reports each pair of after branches that can
admit a common object. For the reverse transition it reports each overlapping
pair from the before branches, since `oneOf` rejects objects satisfying both.
Required fields from either branch must be jointly satisfiable; a shared field
constrained as `integer` and `number` is compatible, while incompatible scalar
types make the pair disjoint. Optional fields may be omitted. Diagnostic branch
coordinates refer to the branch order on the side where the overlap is
admitted, and no generated object content is returned. Diagnostics are sorted
by coordinates; more than 256 reported pairs makes the result inconclusive to keep
output bounded.

Results carry `model_inferred` evidence. The comparison does not validate
runtime outputs, resolve schemas, or establish provider behavior. The decoded
graph is bounded to 20,000 visited values, depth 12, 1,000 keys per object or
array elements, and 512 UTF-16 units per string or key. Malformed, cyclic,
non-JSON, or oversized inputs are inconclusive. The helper is internal and
offline; runtime wiring and shared exports are unchanged.
