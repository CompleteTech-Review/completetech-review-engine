# Offline ModelGuard string enum length fit

`compareModelOutputEnumLengthFit` compares bounded, decoded output schemas
inside `@ctr/evidence` to detect retained direct `required` string properties
whose finite `enum` becomes impossible because every declared member violates
`minLength` or `maxLength`.

Supported object schemas contain only `type: 'object'`, `properties`, and
optional `required` (referencing declared property names without duplicates).
Supported string schemas use explicit `type: 'string'` with optional `enum`
(non-empty array of strings), `minLength`, and `maxLength` (non-negative safe
integers). Other primitive types (`number`, `integer`, `boolean`, `null`) are
accepted with only `type`. Nested object schemas are traversed recursively to
produce deterministic property paths.

Length checks count Unicode code points (`for...of` iteration), not UTF-16 code
units or grapheme clusters. Astral characters count as one code point, combining
marks count as separate code points, and the empty string has length zero. Zero
bounds (`minLength: 0`, `maxLength: 0`) retain empty strings when allowed.

Diagnostics are capped at `model_inferred` and report the property `path`,
`excludedCount`, `belowMinLengthCount`, `aboveMaxLengthCount`, and declared
`minLength`/`maxLength` bounds without emitting literal enum values. Mixed valid
and invalid members remain viable and produce no diagnostic. Optional fields,
added/removed fields, and pre-existing contradictions (where the same property
was already required and impossible in `before`, including `minLength > maxLength`)
are ignored. Duplicate declared enum entries are counted individually.

Unsupported combinators (`anyOf`, `oneOf`, `allOf`, `not`), unresolved `$ref`,
union types, unknown keywords (`pattern`, `format`, `additionalProperties`),
empty or non-string enums, invalid bounds, malformed `required` lists, cyclic
references, and oversized decoded graphs return `inconclusive`. The input graph
bound is 20,000 visited values, depth 12, width 1,000, and 512 UTF-16 code units
per string or key.

Evidence limitations: this helper operates strictly offline on already-decoded
JSON values. It does not invoke models, infer provider behavior, validate real
outputs, detect duplicate JSON object keys dropped during decoding, or evaluate
regex/format constraints. Focused offline verification is the named Vitest file.
