# OpenAPI request readOnly transition

`compareOpenApiRequestReadonlyTransition` compares caller-decoded OpenAPI JSON
documents. It detects a static contract change in which a retained property in
an inline `application/json` request schema becomes explicitly `readOnly: true`.
This describes the schema change only; it does not claim that a server rejects
the property or that any runtime request was exercised.

## Supported subset

The input uses OpenAPI `3.0.x` or `3.1.x`, `paths`, and optional plain-object
`info`. It follows the bounded traversal and path/operation conventions of
`openapi-request-properties.ts`: eight lowercase HTTP methods, exact path and
method identity, optional parameter arrays, operation IDs and response objects.
An operation may have an inline request body with optional description and
required flag. Only the exact `application/json` media entry is inspected; its
schema must be an inline object schema with top-level `properties` and an
optional string array `required`.

Property declarations may include other JSON Schema keywords, but `readOnly`
and `writeOnly`, when present, must be booleans. A declaration setting both to
true is conflicting. References and composition on the request schema or a
top-level property are unsupported. Unsupported shapes, malformed flags and
conflicting flags make the comparison inconclusive and suppress findings.
References are never resolved.

## Comparison semantics

Operations match by exact path and method, and properties by exact top-level
name. A property with explicit `readOnly: true` in the after document produces
a diagnostic when it was writable or absent before. Diagnostics distinguish a
new declaration from a previously declared writable property and include the
prior required state, path, method, property and `static_tool` evidence level.
An absent prior `readOnly` and explicit `false` both mean previously writable.
The diagnostic does not imply whether the property was required in the new
request; `previouslyRequired` records only its prior request status. Unchanged
read-only properties, removed properties, changed response schemas, other media
types and removed operations do not produce findings. Results are deterministic
and inputs are not mutated.

## Bounds and limits

Both complete decoded values, including uninterpreted data, are bounded to
20,000 visited values, depth 12, 1,000 keys per object or elements per array,
and 512 UTF-16 units per string or key. Dense arrays and plain JSON objects are
required. Invalid, cyclic, non-JSON or oversized graphs throw
`invalid or oversized input`.

The caller must provide complete trusted documents, detect duplicate JSON keys
lost during parsing, authenticate execution and bind each document to the
correct repository and revisions. The local fixture measures exact precision
and recall on its labeled cases; external evaluation floors remain open. This
comparator does not validate OpenAPI generally, resolve references, fetch
resources, run tests, or establish runtime compatibility.
