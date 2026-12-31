# Workflow route capacity and boundary limits

`POST /workflow-versions/validate` enforces distinct transport, document-schema,
and policy-diagnostic boundaries. This note records how those boundaries behave
and how `apps/api/test/workflow-route-capacity.test.ts` verifies them through
`buildApp` and Fastify injection.

## Distinct boundaries

| Boundary                                       | Limit                              | Enforced by                                                                                          | Response when exceeded                                                                                                                                                                                                 | Policy reader called? |
| ---------------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| HTTP request body                              | `256 * 1024` (262,144) UTF-8 bytes | Fastify route `bodyLimit` in `apps/api/src/workflow-validation.ts`                                   | HTTP `413` (`{ "error": "request_error", "message": "Request body is too large" }`); response omits `graphValid`                                                                                                       | No                    |
| Graph node count                               | `128` nodes (`min: 2`, `max: 128`) | `WorkflowDocumentShapeSchema` / `WorkflowDocumentSchema` in `packages/core/src/workflow-document.ts` | HTTP `200` with `valid: false`, `graphValid: false`, `complete: false`, `invalid_document` at path `["nodes"]`                                                                                                         | No                    |
| Policy checks near the end of a 128-node graph | All nodes up to array index `127`  | `registerWorkflowValidation` after `WorkflowDocumentSchema.safeParse` succeeds                       | HTTP `200` with `valid: false`, `graphValid: true`, `complete: false` and path-preserving diagnostics (`["nodes", "127", "config", "maxCostMicrousd"]`, `["nodes", "127", "config"]`, `["nodes", "125", "dependsOn"]`) | Yes                   |

## UTF-8 bytes versus JavaScript string length

HTTP `bodyLimit` counts **UTF-8 bytes**, not JavaScript UTF-16 code units
(`.length`). Model references in `model_turn` nodes allow multibyte characters
(`z.string().min(1).max(128)` in `packages/core/src/workflow-document.ts`).

The capacity test pads a schema-valid workflow containing a multibyte model
reference (`model-λ-日本語`) to:

- **Exactly 262,144 UTF-8 bytes**: passes Fastify transport parsing, parses as
  a valid graph (`graphValid: true`), and reads the authorized tenant's policy.
  Because of the multibyte characters, `payload.length` is strictly less than
  262,144.
- **262,145 UTF-8 bytes (one byte over)**: rejected by Fastify with HTTP `413`
  (`{ "error": "request_error", "message": "Request body is too large" }`)
  before schema validation or policy reads, even though `payload.length` remains
  at or below 262,144.

## Tail diagnostics and non-activation

In the 128-node connected workflow fixture, the required `human` gate,
`publisher`, and `finish` sit near the end of the graph, while the `model_turn`
node (`last-turn`) sits at the final array index (`127`). Diagnostics on the
last node retain their exact array index:

- `node_cost_limit_exceeded` at `["nodes", "127", "config", "maxCostMicrousd"]`
- `model_turn_unavailable` at `["nodes", "127", "config"]`
- `required_gate_not_before_publisher` at `["nodes", "125", "dependsOn"]`

Fixing those violations removes the corresponding diagnostics, while `valid` and
`complete` remain `false` and the unresolved policy errors
(`tier_mappings_unavailable`, `independence_unavailable`,
`permissions_unavailable`, `budget_policy_unavailable`) remain present. Passing
validation never authorizes workflow activation.

## Tenant isolation after rejected requests

After a 129-node graph rejection and a 262,145-byte HTTP `413` rejection, a
subsequent valid request for another tenant still succeeds with `graphValid:
true` and reads that tenant's own policy snapshot without leaking diagnostics
or state from earlier requests.

## Out of scope

No live model registry, activation changes, new limits, or authorization
changes are introduced by this test coverage.
