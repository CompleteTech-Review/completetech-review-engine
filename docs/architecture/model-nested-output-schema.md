# ModelGuard nested output schema comparison

`compareModelNestedOutputSchemas` is an offline, bounded comparison for decoded object schemas. Its accepted subset contains objects with `properties` and optional `required` lists, recursively, and primitive leaves of type `string`, `number`, `integer`, `boolean`, or `null`.

Diagnostics carry `path` as an array of property name segments. A property named `a.b` therefore remains distinct from the nested path `a` then `b`. The comparator reports removed required properties, required properties that become optional, and changed primitive types where the property remains under a retained parent. When an object property disappears, it reports that property once if required and does not emit descendant losses. Object properties and required lists may appear in any order; output order is deterministic.

References, composition keywords, unsupported schema shapes, malformed required lists, cycles, and values exceeding the traversal bounds produce one `inconclusive` diagnostic. Evidence remains `model_inferred`: this comparison does not establish runtime validation or provider behavior. Array and enum comparison, prompting, and provider calls are outside this comparator.
