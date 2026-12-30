# ModelGuard output tuple shape comparison

`compareModelOutputTupleSchemas` is an offline, bounded comparison for explicitly ordered JSON Schema tuple outputs in a narrow declared Draft 2020-12 dialect (`https://json-schema.org/draft/2020-12/schema`).

The accepted root schema must declare `$schema` set to that dialect and be either a tuple (`type: 'array'` with a non-empty `prefixItems` array and explicit boolean `items`) or an object (`type: 'object'` with `properties` and optional `required`). Nested nodes may be tuples, objects, or primitive leaves (`string`, `number`, `integer`, `boolean`, `null`).

Diagnostics record `path` as structured segments so tuple indices (`{ kind: 'tuple', index }`) stay distinct from object property names (`{ kind: 'property', name }`). The comparator reports:

- `changed-primitive-type` for common tuple positions and retained nested object properties whose primitive types change;
- `removed-tuple-position` when `prefixItems` becomes shorter;
- `newly-constrained-trailing-position` for each added position when the old tuple allowed trailing items;
- `newly-disallowed-trailing-items` when `items` changes from `true` to `false`.

Trailing `prefixItems` additions to tuples with old `items: false` and `items: false -> true` relaxations do not produce diagnostics. Property order does not affect output order.

Missing or ambiguous dialects (including nested `$schema` declarations), references, composition keywords, homogeneous array bounds, enums, examples, prompt metadata, partial or malformed node shapes, incompatible node-kind changes, cycles, and values exceeding the traversal bounds produce a single `inconclusive` diagnostic without echoing input values. Evidence remains `model_inferred`: this comparison does not establish runtime validation or provider behavior.
