# Offline OpenAPI operation delta

`compareOpenApiOperations` compares two caller-decoded JSON values. It is a narrow
component interpretation of issue #509, not a complete OpenAPI validator or a
compatibility verdict. `complete` means only that this subset was compared; an
empty result never establishes full compatibility. `inconclusive` emits a fixed
code and suppresses all change diagnostics if either document is unsupported or
incomplete. Invalid, cyclic, non-JSON or oversized graphs throw the fixed error
`invalid or oversized input`.

The supported document has exactly `openapi` (3.0.x or 3.1.x) and `paths`.
Path keys begin with `/` and contain only ASCII letters, digits, `_ . / { } ~ -`.
Path items contain only `parameters` and the eight lowercase OpenAPI method keys.
Operations contain only `parameters` and an optional string `operationId` (at
most 128 characters). Parameters are inline objects containing only `name`, `in`
and optional boolean `required`; locations are query, header, path or cookie.
Names use ASCII letters, digits, `_ . -` and start with a letter, digit or `_`,
with a maximum of 128 characters. Path parameters require `required: true`.
Omitted parameter lists are empty, and omitted `required` is false. Duplicate
(name, location) pairs in a single list are inconclusive. Operation parameters
replace path parameters with the same exact, case-sensitive pair. This component
does not validate path templates against parameter names.

Operations match exact path and method, never operationId. It reports removed
operations and parameters newly required on operations present in both documents,
including optional-to-required changes. New operations and optional additions do
not produce diagnostics. Findings have fixed codes and `static_tool` as their
maximum evidence level; their order is deterministic by path, method and
parameter identity. Inputs are not modified. The version belongs to the validator,
not to either document.

Any other field, including references, schemas, request bodies, responses,
security, servers, extensions or OpenAPI metadata, makes the comparison
inconclusive. There is no reference resolution or external fetching. The caller
must provide complete documents conforming to the supported subset; it must not
strip unsupported data and represent the result as a full comparison. A decoded
object cannot reveal duplicate JSON keys lost during parsing. The caller is
responsible for trustworthy decoding, duplicate-key detection and completeness.
Each document is bounded to 20,000 visited values, depth 12, 1,000 keys per
object or elements per array and 512 UTF-16 units per string or key. The bounds
apply to unsupported data too. Plain JSON objects and dense arrays are expected.

The caller must independently authenticate execution, bind both documents to the
correct repository and revisions, and match any result to a finding. Report data
cannot assert provenance, evidence level, tool execution or authorization. This
helper neither runs Spectral or OpenAPI diff nor integrates with the sandbox,
manifest, shared exports, CI, UI or live systems. No test, drill or load test is
implied. The existing manifest already declares baseline tools, and the review
contract already specifies the `static_tool` ceiling; pinned sandbox execution,
normalization and verified provenance remain with integration owners. An owner
must confirm the interpretation against the unavailable original specification.
No ADR is needed for this internal pure comparator.
