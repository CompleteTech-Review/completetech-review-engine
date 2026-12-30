# Offline ModelGuard array schema delta

`compareModelArraySchemas` is an offline comparison for a narrow subset of
decoded ModelGuard output schemas. Each input is an object schema whose declared
properties are arrays with one inline primitive item type (`string`, `number`,
`integer`, `boolean`, or `null`). Array properties may declare `minItems` and
`maxItems`; limits must be safe nonnegative integers and, when both are present,
the minimum cannot exceed the maximum. References, tuples, compositions,
nested arrays and objects, and extra keywords make the comparison inconclusive.

The helper compares properties present as arrays in both revisions. It emits
`changed-array-item-type` when the primitive item type changes,
`increased-min-items` when the effective minimum rises, and
`decreased-max-items` when the effective maximum falls. Missing `minItems` has
the JSON Schema default of zero, so omission and explicit zero are equivalent
for minimum comparisons. Missing `maxItems` is unbounded; an explicit zero is a
real bound and is reported when newly added. Diagnostics include the property
and changed values where present, in deterministic property order. Added or
removed array properties and unchanged constraints do not produce diagnostics.

Results and diagnostics are `model_inferred`. This helper does not validate
runtime outputs, resolve schemas, run inference, or establish full compatibility.
Inputs are caller-decoded, so duplicate JSON keys already lost during parsing
cannot be detected. The decoded graph is bounded to 20,000 visited values, depth
12, 1,000 keys per object or array elements, and 512 UTF-16 units per string or
key; malformed, cyclic, non-JSON, or oversized graphs throw
`invalid or oversized input`.

Offline verification covers the focused Vitest file only. No model provider,
GitHub integration, external sandbox, or live system is exercised by this helper.
