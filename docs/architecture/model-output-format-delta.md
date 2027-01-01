# Offline ModelGuard output format delta

`compareModelOutputFormats` compares caller-decoded ModelGuard output schemas
without validating outputs or contacting a model provider. It reports only
changes to explicit `format` annotations on retained string properties.

## Input contract

Each input is a plain decoded JSON object schema with `type: "object"` and a
plain `properties` object. Properties may be inline objects of the same form,
or primitive schemas with `type` set to `string`, `number`, `integer`,
`boolean`, or `null`. A string property may include `format`; its name must
match `/^[A-Za-z][A-Za-z0-9._-]{0,63}$/`. Optional `required` arrays must be
dense, contain unique declared property names, and use the supported property
name syntax. Extra schema keywords, references, compositions, malformed format
values, and unsupported schemas make the entire comparison inconclusive.

## Diagnostics

For a property present at the same path with the same primitive type in both
schemas, the helper reports `newly-annotated-format`, `removed-format`, or
`changed-format` as appropriate. Absent formats compare as absent, and stable
annotations produce no diagnostic. Added and removed properties are ignored.
Paths are arrays of property-name segments, so a property named `user.email`
is distinct from the nested path `user` then `email`. Results and diagnostics
carry `model_inferred` evidence. Format annotations are metadata here; these
diagnostics do not claim that a format was validated or enforced.

Diagnostics contain only the path and format names, never examples, prompts,
descriptions, or model response text. Any unsupported retained type change
makes the whole result inconclusive and suppresses change diagnostics.

## Bounds and limits

Each decoded graph is traversed before interpretation and limited to 20,000
visited values, depth 12, 1,000 object keys or array elements, and 512 UTF-16
units per string or key. Cycles, sparse arrays, accessors, non-enumerable or
symbol properties, non-JSON values, and oversized inputs throw the fixed error
`invalid or oversized input`. Duplicate JSON keys already lost by decoding
cannot be detected. This helper does not resolve references, validate runtime
values, infer schemas, or establish schema compatibility.
