# Missing required properties in OpenAPI response examples

`compareOpenApiResponseExampleRequired` is an internal, offline helper in
`@ctr/evidence`. It complements the [scalar enum check](openapi-response-example-fit.md)
by checking whether required keys are present in named response examples.

## What produces a finding

The helper matches the exact path, lowercase HTTP method, explicit success
status (`200` through `299`), case-insensitive `application/json` media type
and exact example name in two caller-decoded documents. For each retained
example it checks each required property against the example in **that same
revision**. It reports an omission only if it is new.

For example, if `id` was required and the example drops it, the helper reports
`id`. If both examples omit `id` and the schema makes it required, the helper
also reports `id`. A previously missing required property stays silent even
when another property in the same example goes missing.

- Any own key counts as present, including a value of `false`, `0`, `""` or
  `null`. Type, nullability and enum validation are outside this check.
- Each revision excludes `writeOnly: true` properties from its response
  requirements. Required read-only properties still count.
- Added, removed or renamed examples and singular `example` values are ignored.
  Entries with `$ref`, `externalValue` or no `value` are unavailable. The
  helper never fetches or resolves them.

## Input limits

The document, paths, operations, explicit status keys and media names follow
the [response example fit subset](openapi-response-example-fit.md) for OpenAPI
3.0.x and 3.1.x. Only success response content is inspected. Media names must
be concrete, bare and unique after case folding. Other media types, including
`+json` subtypes, are outside the comparison.

Each inspected `application/json` schema must be an inline `type: object`
with a `properties` object and an explicit `required` array. An empty array
is accepted. Names must be unique strings declared in `properties`. The only
other supported schema keyword is boolean `additionalProperties`.

Property schemas are inline objects. They may specify a scalar `type`
(`string`, `integer`, `number`, `boolean` or `null`), scalar `enum` entries,
string `description` and `format`, and boolean `nullable`, `readOnly` and
`writeOnly`. Both access flags cannot be true together. Named inline examples
allow optional string `summary` and `description` and a flat object `value`
with scalar members.

Unsupported shapes in either document, including schema references, composition,
nested objects and arrays, yield `status: 'inconclusive'` with only
`{ code: 'inconclusive' }`. The helper checks both entire decoded inputs,
including ignored sections, for plain JSON data and dense arrays. Per document
it allows 20,000 visited values, depth 16, 1,000 keys per object or elements
per array, and 512 UTF-16 units per key or string. Cycles, non-JSON values
and exceeded limits throw `invalid or oversized input`.

## Output and evidence

A `complete` result covers only this subset. Each
`missing-required-response-example-property` diagnostic contains `path`,
`method`, `status`, canonical `mediaType`, `exampleName`, `property` and
`evidenceLevel: 'static_tool'`. The helper orders findings by these coordinates
in UTF-16 code unit order and returns the first 200 with `truncated: true`
if more exist. It leaves inputs unchanged and omits sample values, summaries,
descriptions and schema contents.

The caller must ensure complete decoding, detect duplicate JSON keys before
decoding loses them, and verify provenance and revision bindings before using
the result as evidence. The ceiling is `static_tool`. This helper makes no
compatibility verdict or claim about executed tests, drills or load tests.
It runs no external tools and leaves the sandbox, package exports, manifest,
policy and UI unchanged.
