# Offline ModelGuard array item enum comparison

`compareModelArrayItemEnums` compares bounded, caller-decoded object schemas. The
supported subset has array properties with one inline primitive item type
(`string`, `number`, `integer`, `boolean`, or `null`). An item may omit `enum`
to mean unrestricted values, or provide a non-empty enum whose members match the
declared type. `minItems` and `maxItems` are accepted as valid schema context but
do not affect this comparison. Properties are compared only when retained as
arrays with the same item type; added or removed properties, changed item types,
and widening do not produce diagnostics. Tuple items, references, compositions,
nested items, extra keywords and malformed enum members make the result
inconclusive rather than yielding partial findings.

The helper reports when unrestricted items become enumerated and when an
existing enum loses options. Counts represent distinct options, so duplicate
members do not inflate totals. Matching is exact and type-aware; string `"1"`
does not equal numeric `1`. Diagnostics contain the property path and counts,
never enum values, and are sorted by property path. Results and diagnostics are
capped at `model_inferred` evidence.

Inputs must already be decoded JSON-like values. The graph is bounded to 20,000
visited values, depth 12, 1,000 keys per object or array elements, and 512
UTF-16 units per string or key. Malformed, cyclic, non-JSON, or oversized graphs
throw the fixed error `invalid or oversized input`. Duplicate JSON object keys
lost by the caller's decoder cannot be detected. This helper does not inspect
actual model responses, modify prompts, validate runtime outputs, invoke tools,
or establish full schema compatibility. It is internal and offline; no shared
package export or CI execution claim is implied.
