# Offline OpenAPI request body delta

`compareOpenApiRequestBodies` compares two caller-decoded JSON values. It is a
narrow component interpretation of issue #509, not a complete OpenAPI validator
or compatibility verdict. `complete` means only that this subset was compared;
an empty result never establishes full compatibility. `inconclusive` emits one
fixed code and suppresses all change diagnostics if either document is unsupported
or incomplete. Invalid, cyclic, non-JSON or oversized graphs throw the fixed error
`invalid or oversized input`.

The supported document has `openapi` (3.0.x or 3.1.x), `paths` and optional
object `info`. Path keys begin with `/` and contain only ASCII letters, digits,
`_ . / { } ~ -`. Path items contain only `parameters` and the eight lowercase
OpenAPI method keys. Operations contain only `parameters`, optional object
`responses`, optional string `operationId` (at most 128 characters), and optional
inline `requestBody`. The body contains only optional string `description`, a
nonempty object `content` whose values are objects, and optional boolean
`required`. Omitted `required` is false. References and other body fields are
unsupported. Content and schema payloads are bounded but not inspected.

Operations match exact path and method, never operationId. The comparison reports
a body that becomes required on a retained operation when the old body was absent
or optional. New operations, optional additions, unchanged optional bodies and
loosening do not produce diagnostics. Findings have a fixed code and
`static_tool` as their maximum evidence level. Diagnostics are deterministic by
path and method. They contain no examples or payload data. Inputs are not
modified. This component does not evaluate schemas or claim full API compatibility.

There is no reference resolution or external fetching. The caller must provide
complete documents conforming to this supported subset; it must not strip
unsupported data and represent the result as a full comparison. A decoded object
cannot reveal duplicate JSON keys lost during parsing. The caller is responsible
for trustworthy decoding, duplicate-key detection and completeness. Each document
is bounded to 20,000 visited values, depth 12, 1,000 keys per object or elements
per array and 512 UTF-16 units per string or key. The bounds apply to ignored
payload data too. Plain JSON objects and dense arrays are expected.

The caller must independently authenticate execution, bind both documents to the
correct repository and revisions, and match any result to a finding. Report data
cannot assert provenance, evidence level, tool execution or authorization. This
helper neither runs Spectral or OpenAPI diff nor integrates with the sandbox,
manifest, shared exports, CI, UI or live systems. No test, drill or load test is
implied. Pinned sandbox execution, normalization and verified provenance remain
with integration owners. An owner must confirm the interpretation against the
unavailable original specification. No ADR is needed for this internal pure
comparator.
