# ModelGuard dependentRequired comparison

`compareModelRequiredDependencies` is an internal, bounded, offline comparison of `dependentRequired` constraints on inline object schemas decoded by ModelGuard. For each trigger key on a retained object path, it reports newly required companion keys (`added-required-dependency`) and removed obligations (`removed-required-dependency`), preserving the direction of change. Diagnostics preserve property paths as segments, so `['billing.info']` remains distinct from `['billing', 'info']`.

## Accepted subset and semantics

The accepted subset contains objects with `type: 'object'`, a `properties` object, an optional `required` list of unique declared names, and an optional `dependentRequired` record mapping declared trigger names to arrays of unique declared companion names. Properties may be nested inline objects or unconstrained primitive leaves (`string`, `number`, `integer`, `boolean`, `null`). Each schema node may contain only the keywords listed for its kind.

The helper applies the existing schema comparison limits: at most 20,000 nodes, depth 12, width 1,000, and string length 512. Property names must match `/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/`. Diagnostics are emitted in deterministic code-unit order by path, trigger, companion property, and diagnostic code.

Reordered `dependentRequired` arrays and trigger keys are equivalent. Self references (such as `token: ['token']`) are treated as tautologies and ignored. Unconditional `required` keys are kept separate: a companion key that is unconditionally required in either revision is not reported as a newly added or removed conditional dependency.

## Limits and non-claims

Malformed `dependentRequired` entries, undeclared trigger or companion names, duplicate entries, `$ref` (local or external), composition keywords (`allOf`, `anyOf`, `oneOf`, `not`), legacy `dependencies`, `dependentSchemas`, unsupported object or leaf keywords, incompatible retained object/leaf shapes, cycles, and limit violations yield a single `inconclusive` diagnostic with no partial findings. Evidence is capped at `model_inferred`. This helper makes no provider calls, executes no model or sandbox, does not claim full JSON Schema equivalence, and leaves package exports and publication unchanged.
