# Offline ModelGuard unique array capacity check

`compareModelArrayUniqueCapacity` compares two caller-decoded object schemas.
Each declared property must be an array with inline primitive `items.type` and
a nonempty `items.enum` containing unique values that match that type. Supported
types are `string`, `number`, `integer`, `boolean`, and `null`. Integer enum
values must be safe integers. Arrays may declare safe nonnegative `minItems` and
`maxItems` with the minimum no greater than the maximum, plus boolean
`uniqueItems`. References, tuples, compositions, nested items, extra keywords,
duplicate enum values, and invalid constraints make the comparison
inconclusive.

The helper compares properties retained by name. An omitted `minItems` means
zero, and omitted `uniqueItems` means false. The enum capacity is the count of
its scalar values. A domain is impossible when `uniqueItems` is true and
`minItems` exceeds that capacity. A `newly-impossible` diagnostic is emitted
only when a retained domain changes from possible to impossible, including
changes caused by an enum shrinking, enabling uniqueness, or increasing the
minimum. Domains already impossible before the comparison do not produce a new
diagnostic. Diagnostics contain the property, required length, and capacity;
enum contents are never returned. Output ordering is deterministic by property
name.

Results and diagnostics are versioned (`1.0.0`) and marked `model_inferred`.
This is an internal offline helper: it does not validate runtime outputs,
resolve schemas, invoke a model, render templates, or establish general schema
satisfiability. Inputs must be decoded JSON-like values. Duplicate JSON object
keys lost during decoding cannot be detected. The graph is bounded to 20,000
visited values, depth 12, 1,000 keys per object or array elements, and 512
UTF-16 units per string or key; malformed, cyclic, non-JSON, or oversized graphs
throw `invalid or oversized input`.

Verification uses the focused Vitest file and repository checks. No model
provider, GitHub integration, or live system is exercised.
