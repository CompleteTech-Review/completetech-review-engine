# Offline ModelGuard string output domains

`compareModelOutputStringDomain` compares retained top-level string properties
in caller-decoded ModelGuard object schemas. It reports a property when its
prior explicit string enum had one or more members inside the declared length
bounds and its new explicit enum has no members inside the new bounds. The
diagnostic includes the property path and the counts of prior feasible members,
new feasible members, and new enum members. It never copies enum contents.

Length checks count Unicode code points, matching the JSON Schema meaning of
`minLength` and `maxLength`; UTF-16 surrogate pairs count as one code point.
An empty string therefore has length zero. Missing `minLength` means zero and
missing `maxLength` is unbounded. Enum order does not affect the result.
Properties added or removed, enum-free properties, and domains that were
already empty are ignored. A surviving allowed member prevents a diagnostic.

The supported subset is a decoded object with primitive properties. String
properties may contain only `type`, `minLength`, `maxLength`, and `enum`;
non-string primitive properties may contain only `type`. Bounds must be safe
nonnegative integers with a nonempty interval. An explicit enum must be a
nonempty list of distinct strings. Patterns, coercion, references, composition,
nested schemas, and unrestricted schema evaluation are unsupported and make the
comparison inconclusive. Malformed, cyclic, non-JSON, and oversized decoded
graphs throw `invalid or oversized input`. The graph is bounded to 20,000
visited values, depth 12, 1,000 keys per object or array elements, and 512
UTF-16 units per string or key.

Results are capped at `model_inferred`. This internal offline comparator does
not validate generated output, run a model, contact GitHub, or establish full
schema compatibility. It is not wired to sandbox execution or policy changes.
