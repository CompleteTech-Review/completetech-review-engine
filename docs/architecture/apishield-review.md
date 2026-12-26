# APIShield review contract

The APIShield manifest on main already states the review scope and declares baseline Spectral and OpenAPI diff and optional CI tools. This offline contract corresponds to `api-shield-review-rubric@0.1.0`. It is an engineering interpretation of the issue, not recovered specification wording or owner approval.

Compare the changed behavior with available contracts and code. Cite the endpoint and affected location, explain impact and propose a concrete remedy. Treat absent contracts or evidence as unknown and do not claim a tool or test ran. Inspect:

- Endpoints: method, route, version compatibility and behavior promised to clients.
- Middleware: ordering, error propagation and whether requests and responses pass through the intended handlers.
- Request and response schemas: required fields, types, status codes and compatibility with the implementation.
- Validation: accepted and rejected inputs, boundaries and consistent error responses.
- Pagination: limits, cursor or offset semantics, stable ordering and continuation behavior.
- Idempotency: retry behavior, duplicate effects and the scope and lifetime of any key, where a contract exists.

| Actionable output      | Finding type             | Maximum evidence level |
| ---------------------- | ------------------------ | ---------------------- |
| Contract defect        | `contract-defect`        | `runtime_verified`     |
| Response inconsistency | `response-inconsistency` | `runtime_verified`     |
| Validation failure     | `validation-failure`     | `runtime_verified`     |
| API design improvement | `api-design-improvement` | `runtime_verified`     |

These are possible ceilings, not evidence assignments. The model schema accepts only `model_inferred`; a stronger level requires matching, independently trusted evidence. Without CI evidence the issue's stated ceiling is `static_tool`, and only when a matching static tool actually supports the finding. The contract neither runs tools nor promotes evidence from context text.

`buildApiShieldPrompt` puts unchanged shared context before specialist instructions, allowing a common cache prefix. Its marker check does not authenticate context; the caller must use the authorized, run-bound artifact. It does not configure or prove provider caching. The strict `ApiShieldFindingSchema` extends the common finding with a type and endpoint, accepts only open APIShield model findings and rejects extra fields including verdict and decision. The existing deterministic policy computes decisions independently of model verdicts.

The shared stage already has a shared-context prefix and generic model-finding validation, but does not resolve this rubric or validate this extension, and its `findings` output identifier differs from the manifest's `specialist-finding`. A runtime owner must integrate reference resolution and extension validation and reconcile the output contract. Provider cache configuration and live cache evidence also remain with the runtime owner. The original specification sections are unavailable for owner verification. Baseline tools, CI ingestion and the evaluation floor are separate tasks; no live review was performed.
