# Offline OpenAPI conditional request requirements

`compareOpenApiRequestConditionalRequired` compares caller-decoded OpenAPI
documents. It is an internal, narrow structural comparator, not a complete
OpenAPI validator or compatibility verdict. `complete` means only that the
documented subset was compared. `inconclusive` emits one fixed code and
suppresses findings if either document cannot be interpreted. Invalid, cyclic,
non-JSON or oversized graphs throw `invalid or oversized input`.

## Supported subset

Documents use OpenAPI 3.0.x or 3.1.x and contain `paths` with optional plain
object `info`. Path items and operations use the same bounded inline shape as
the request property comparator. Operations match by exact path and method.
Request bodies must be inline and may contain only `description`, `required`
and `content`. The `application/json` media object contains only an inline
`schema`. Other media entries are bounded but not inspected.

The JSON schema is an inline object schema with `type: object`, optional plain
object `properties`, optional unique string array `required`, and optional
`if`, `then` and `else`. The supported `if` has exactly one property and a
`required` array naming that property; that property schema contains only a
scalar `const` (string, finite number, boolean or null). This means the
discriminator must be present for the predicate to match. Each branch contains
only an optional unique string array `required`. References, other predicates,
additional schema keywords and composition are unsupported and make the whole
comparison inconclusive. There is no reference resolution.

## Comparison semantics

On a retained operation, a conditional comparison is made only when both
documents have the same discriminator property and a type-sensitive equal
constant. A different constant or discriminator does not match and produces no
conditional finding. The `then` and `else` required-name sets are compared
independently, so a field moved into the other branch is reported as newly
required in that branch. List ordering has no meaning. New fields already
listed in `required` at the schema's unconditional level on either side are
excluded. Removed conditional requirements, new operations and operations
without a supported predicate do not produce findings.

Each finding contains the path, method, branch, discriminator property, scalar
constant, required property name and `static_tool` evidence level. It contains
no schema or example payload. Results have deterministic path, method, branch
and property order. Inputs are not modified. A maximum of 1,000 findings is
returned; larger results become inconclusive.

The entire decoded documents, including ignored payloads, are bounded to
20,000 visited values, depth 12, 1,000 keys per object or elements per array,
and 512 UTF-16 units per string or key. The caller must supply complete and
trustworthy documents and detect duplicate JSON keys lost during decoding.
This helper does not run a sandboxed OpenAPI tool or integrate with the
normalizer, manifest, UI or live systems. The Tier 0 sandbox baseline,
normalization and verified provenance remain unverified and require the
sandbox integration owner. No test, drill or load test is implied. The
original specification and sandbox are unavailable here; their owners must
confirm the mapping and integration. This is an internal pure comparator, so
no ADR is needed.
