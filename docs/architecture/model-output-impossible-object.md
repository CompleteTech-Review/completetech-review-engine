# ModelGuard impossible object output comparison

`compareModelOutputImpossibleObjects` is a bounded, offline comparison for contradictions newly introduced in inline object output schemas. It emits `model_inferred` diagnostics with the object path and both limits that establish each contradiction. The helper makes no provider calls and does not claim that schemas without a reported contradiction are valid in every respect.

## Accepted subset and semantics

Objects may contain `type: 'object'`, a `properties` map, optional `required`, nonnegative safe integer `minProperties` and `maxProperties`, and optional boolean `additionalProperties`. Inline child objects and primitive leaves (`string`, `number`, `integer`, `boolean`, `null`) are traversed. References, composition, schema-valued `additionalProperties`, malformed bounds, and unsupported keywords yield one `inconclusive` diagnostic.

A required name counts once, including duplicate entries. An open object (the default, or `additionalProperties: true`) permits names beyond its declared `properties`, so `minProperties` cannot be disproved from the declared property count. A closed object (`additionalProperties: false`) has only its declared names available; it is impossible when `minProperties` is larger than that count. Any object is impossible when its distinct required-name count exceeds `maxProperties`.

Only newly introduced contradictions on object paths present in both schemas are reported. Paths are arrays of name segments, and diagnostics sort by path and code. Removed or added properties alone are not treated as evidence. Input traversal is bounded to 20,000 nodes, depth 12, width 1,000, and string length 512.

## Limits and evidence

Unsupported composition and references are inconclusive because this helper does not resolve or combine schema branches. Missing before/after observations, invalid shapes, excessive input, and incompatible retained object/leaf shapes are also inconclusive. A complete result means only that this bounded comparison found no newly introduced contradiction of the two supported forms; it is not a general schema validity guarantee. Evidence is capped at `model_inferred`.
