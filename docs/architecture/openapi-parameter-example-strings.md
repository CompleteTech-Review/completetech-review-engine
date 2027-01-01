# Offline OpenAPI parameter example string bounds

`compareOpenApiParameterExampleStrings` is an internal offline comparator in
`@ctr/evidence`. It compares retained inline string examples attached directly
to parameters against tightened `minLength` and `maxLength` bounds on retained
parameters. Findings report the parameter identity, example identity, observed
Unicode code point length, and violated bound; example values are never copied
to diagnostics.

`complete` means the supported decoded subset was inspected. An empty result
does not mean every parameter had example coverage, every example was available,
or every OpenAPI schema is valid. Missing, removed, and unavailable examples are
skipped, and this helper does not infer validation success from absent coverage.
Unsupported or ambiguous structures make the whole comparison `inconclusive`
with one fixed diagnostic. Cyclic, non-JSON, or oversized inputs throw
`invalid or oversized input`.

## Supported subset

Inputs are caller-decoded OpenAPI `3.0.x` or `3.1.x` documents with `paths` and
optional plain object `info`. Path keys use the bounded ASCII form supported by
the neighboring OpenAPI evidence helpers. Path items have only an optional
parameter array and lowercase HTTP method operations. Operations accept optional
parameter arrays, `operationId`, `responses`, and `requestBody`. Parameter
objects accept `name`, `in`, descriptive metadata, an inline `schema`, and
`example` or named `examples`. Parameter references, `content`, schema
references, compositions, other schema keywords, non-string schemas and malformed
bounds are unsupported. Inline string schemas use only `type: 'string'`,
`minLength`, and `maxLength`; omitted bounds mean zero and unbounded respectively.

Named example objects may contain `summary`, `description`, and string `value`.
Entries using `$ref` or `externalValue` are unavailable and skipped without
resolution. A parameter's singular `example` is identified as `example`; named
entries use their exact map keys. Supplying both forms is unsupported.

## Comparison and evidence limits

Operations match by exact path and method. Parameters match by name and location;
header names are compared case-insensitively, while query, path, and cookie names
are case-sensitive. Operation parameters replace path-level parameters with the
same identity. Examples match by exact identity. A finding requires the example
to fit the before bounds and violate a strictly tightened after bound. Preexisting
violations, changed or removed examples, new parameters, and missing bounds are
not reported. String lengths count Unicode code points, so a surrogate pair
counts as one and a combining mark counts as a separate code point.

Diagnostics have `static_tool` as their evidence ceiling. The helper performs no
network access, reference resolution, general schema validation, provenance
verification, or runtime/client testing. It does not establish full API
compatibility, and no coverage claim follows from an empty diagnostic list.

Both inputs, including ignored sections, are bounded to 20,000 visited values,
depth 12, 1,000 keys per object or elements per array, and 512 UTF-16 units per
string or key. Plain JSON objects and dense arrays are expected. Duplicate JSON
keys lost during decoding cannot be detected.
