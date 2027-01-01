# ModelGuard finite property name capacity

`compareModelOutputFiniteKeyCapacity` is a bounded, offline comparison of inline object schemas decoded by ModelGuard. It reports a newly impossible `minProperties` constraint when `propertyNames.enum` admits fewer distinct names than the required minimum. The diagnostic includes the object path, required count, possible count, and `model_inferred` evidence; it never includes enum examples.

## Input contract and semantics

Inputs are before and after schema objects with `type: 'object'` and a `properties` object. Inline child objects use the same form; primitive leaves contain only a string `type`. Object keywords are limited to `type`, `properties`, `required`, `propertyNames`, `minProperties`, `maxProperties`, and boolean `additionalProperties`. `required`, when supplied, must contain unique names declared in `properties`. Property names in `properties` must match `/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/`.

`propertyNames` is considered finite only in the supported form `{ enum: string[], minLength?, maxLength? }`. Length limits use Unicode code point counts and filter enum values before duplicates are removed. `minProperties` is compared with the count of distinct admitted strings. With `additionalProperties: false`, the finite set is intersected with explicitly declared property names. Declared properties remain optional unless listed in `required`; they do not increase `minProperties` or the finite capacity by themselves. Without an enum, extra names remain open and no capacity is inferred.

An `impossible-key-capacity` diagnostic is emitted only when the after schema is impossible and the before schema was not already impossible at the same retained object path. Results are deterministic and contain no partial findings if any supported-subset assumption fails.

## Bounds and limitations

Traversal is limited to 20,000 visited values, depth 12, width 1,000, and 512 UTF-16 units per string or key. Patterns, schema-valued `additionalProperties`, references, composition keywords, unsupported property name keywords, malformed constraints, and incompatible retained object/leaf shapes yield one `inconclusive` diagnostic. Open dictionaries, removed paths, and unchanged or already impossible constraints do not produce findings.

Evidence remains capped at `model_inferred`. This helper makes no model or inference calls and does not validate generated outputs or claim runtime enforcement. Focused verification uses the direct Vitest module test.
