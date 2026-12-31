# Offline ModelGuard enum null membership

`compareModelOutputEnumNullMembership` compares bounded, decoded output schemas
inside `@ctr/evidence`. It walks object properties and supported primitive
schemas (`string`, `number`, `integer`, `boolean`, `null`, including unique type
unions). Object properties do not admit null. For each retained primitive
property, effective null membership is true only when the declared type admits
null and either no enum is present or its enum contains the JSON value `null`.
The string value `"null"` does not count.
The comparison reports only a false-to-true transition and gives the property
path as path segments in deterministic order, including when an object becomes a
nullable primitive. Added and removed properties are ignored; optionality does
not change a property's value type.

Unknown keywords, references, compositions, unsupported enum values, malformed
required lists, and incomplete or oversized decoded graphs make the whole result
inconclusive. Results are capped at `model_inferred`: this helper does not
execute prompts, infer provider behavior, validate actual outputs, or establish
full schema compatibility. Input is already decoded, so duplicate JSON keys
discarded by the decoder cannot be detected. The graph bound is 20,000 visited
values, depth 12, width 1,000, and 512 UTF-16 units per string or key.

Focused offline verification is the named Vitest file. No provider, GitHub
connection, runtime wiring, or external system is involved.
