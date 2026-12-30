# Offline ModelGuard array uniqueness check

`compareModelArrayUniqueness` is an offline comparison for a narrow subset of
decoded ModelGuard output schemas. Each input is an object schema with optional
`required` names and declared `properties` whose values are arrays with one
inline primitive item type (`string`, `number`, `integer`, `boolean`, or
`null`). Array properties may declare `minItems`, `maxItems`, and `uniqueItems`.
Item limits must be safe nonnegative integers with `minItems <= maxItems` when
both are present. `uniqueItems`, when present, must be a boolean. Nonboolean
`uniqueItems` values, references, tuples, compositions, nested arrays or
objects, and extra keywords make the comparison inconclusive.

The helper compares matching inline array properties by name across both
revisions. Absent `uniqueItems` defaults to `false` under JSON Schema, while an
explicit `false` is preserved as `beforeUniqueItems: false` in emitted
diagnostics so omission remains distinguishable from an explicit setting. The
helper emits `added-unique-items` only when uniqueness changes from effectively
`false` to `true` and duplicates were possible under the prior cardinality
(`maxItems` omitted or greater than `1`). When the prior `maxItems` is `0` or
`1`, newly added `uniqueItems: true` is suppressed. Relaxations from `true` to
`false` or omission, unchanged rules, added or removed properties, and item-type
or length-only changes do not produce diagnostics. This helper does not alter
`compareModelArraySchemas` item-type or length diagnostics.

Results and diagnostics are versioned (`1.0.0`) and marked `model_inferred`.
This helper does not validate runtime outputs, resolve schemas, invoke a model,
or establish full compatibility. Inputs are caller-decoded, so duplicate JSON
keys already lost during parsing cannot be detected. The decoded graph uses the
same bounds as `model-array-schema-delta`: 20,000 visited values, depth 12,
1,000 keys per object or array elements, and 512 UTF-16 units per string or key;
malformed, cyclic, non-JSON, or oversized graphs throw
`invalid or oversized input`.

Offline verification covers the focused Vitest file only. No model provider,
GitHub integration, external sandbox, or live system is exercised by this helper.
