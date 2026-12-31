# Offline ModelGuard propertyNames constraint comparison

`compareModelOutputPropertyNames` compares caller-decoded object schemas in a bounded subset to detect loss or relaxation of `propertyNames` constraints on retained dictionary outputs. It is kept distinct from `additionalProperties`, which constrains dictionary values rather than key names: changes to an inline primitive `additionalProperties` type do not produce `propertyNames` diagnostics, and conversion to `additionalProperties: false` (a closed object) does not emit a lost-key-restriction diagnostic.

The supported `propertyNames` subset accepts plain objects containing any combination of:

- `enum`: non-empty array of literal strings (order and duplicate entries are ignored when comparing permitted name sets).
- `minLength`: non-negative safe integer (`0` is treated as equivalent to an omitted `minLength`).
- `maxLength`: non-negative safe integer (when both `minLength` and `maxLength` are present, `minLength > maxLength` is rejected as inconclusive).

An empty `propertyNames: {}` object is accepted as unconstrained so removing previously declared constraints produces `removed-property-name-constraint` diagnostics. Each constraint kind (`enum`, `minLength`, `maxLength`) is compared independently; the comparator does not infer overall compatibility from overlapping constraints. It emits:

- `removed-property-name-constraint` when a prior `enum`, `minLength > 0`, or `maxLength` constraint is dropped on a non-closed retained object.
- `widened-key-min-length` when `minLength` decreases.
- `widened-key-max-length` when `maxLength` increases.
- `added-permitted-property-names` when `enum` gains names not present before (recording `addedCount` rather than echoing key strings).

Diagnostic paths are arrays of property segments sorted deterministically by path, constraint kind, and code. Diagnostics never include prompt material, generated output, or literal enum values.

The supported object subset allows `type: "object"`, `properties`, `required`, `additionalProperties` (`false` or an inline primitive `{ type }`), and `propertyNames`. Supported primitive types are `string`, `number`, `integer`, `boolean`, and `null`. References (`$ref`), `pattern`, compositions, non-string or empty `enum` arrays, malformed or contradictory bounds, unknown keywords, and object/primitive shape mismatches make the comparison `inconclusive` with no partial diagnostics.

Decoded inputs are bounded to 20,000 visited values, depth 12, 1,000 keys per object or array elements, and 512 UTF-16 units per string or key. Cyclic, non-JSON, malformed, or oversized graphs are inconclusive. Results carry `model_inferred` evidence and validator version `1.0.0`. The module stays internal to `packages/evidence/src/model-output-property-names.ts`; package exports, live execution, and policy are unchanged. Focused verification uses `packages/evidence/test/model-output-property-names.test.ts`.
