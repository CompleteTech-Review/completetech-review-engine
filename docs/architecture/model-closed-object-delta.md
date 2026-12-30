# ModelGuard additionalProperties comparison

`compareModelClosedObjectSchemas` is an internal, bounded, offline comparison of inline object schemas decoded by ModelGuard. It reports when a retained object begins rejecting extra keys or stops rejecting them. Diagnostics preserve property paths as segments, so `['metrics.latency']` remains distinct from `['metrics', 'latency']`.

## Accepted subset and semantics

The accepted subset contains objects with `type: 'object'`, a `properties` object, an optional `required` list of unique declared names, and an optional boolean `additionalProperties`. Properties may be nested inline objects or unconstrained primitive leaves (`string`, `number`, `integer`, `boolean`, `null`). Each schema node may contain only the keywords listed for its kind. The helper traverses at most 20,000 nodes, depth 12, width 1,000, and string length 512. Property names must match `/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/`.

Under the supported JSON Schema semantics, omitted `additionalProperties` is equivalent to `true`: extra keys are allowed. Explicit `false` rejects extra keys. Therefore omission and explicit `true` are equivalent, and only transitions to or from `false` produce a diagnostic. Comparisons are made at the root and at retained nested object paths. Added and removed properties do not produce findings.

Schema-valued `additionalProperties`, references, composition keywords, unsupported or malformed nodes, incompatible retained object/leaf shapes, cycles, and limit violations yield one `inconclusive` diagnostic with no partial findings. Evidence is capped at `model_inferred`; this helper makes no provider calls and does not claim runtime validation or generated model output.
