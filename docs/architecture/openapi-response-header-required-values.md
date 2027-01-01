# Required response header values and consumer expectations

`compareOpenApiResponseHeaderRequiredValues` is a private, offline comparator in
`@ctr/evidence`. It receives decoded before and after OpenAPI documents plus
explicit consumer expectations. An expectation identifies an exact path,
lowercase HTTP method, explicit response status, case-insensitive header name,
and a nonempty set of literal accepted strings.

A comparison applies only when the same header is required in both documents
and both inline schemas expose finite, unique string enums. For each matching
expectation, unsupported values from the old enum are reported as
`preExistingValues`; values in the new enum but absent from both the old enum
and consumer set are `newlyUnsupportedValues`. Values compare literally and
case sensitively. Reordering is immaterial. A consumer superset produces no
finding. The finding includes deterministic sorted value arrays, normalized
header name and `static_tool` evidence attribution.

Operations join by exact method and path, then by exact response status and
case-insensitive header name. Headers shared by responses remain independent.
Missing declarations and requiredness changes remain owned by the existing
required-header checks. General enum widening remains owned by the response
enum expansion check. Unconstrained, referenced, malformed or otherwise
unresolvable schemas do not produce value findings; this comparator does not
infer consumer behavior or schema values.

Both documents and the expectations are bounded to 20,000 visited values,
depth 12, 1,000 keys or array entries and 512 UTF-16 units per string/key.
Malformed documents or expectations produce one fixed inconclusive diagnostic;
cyclic, non-JSON or oversized inputs throw `invalid or oversized input`.
No references are resolved and no external calls are made. The helper is not
barrel-exported and is not activated at runtime.
