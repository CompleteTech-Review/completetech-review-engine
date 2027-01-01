# Workflow validation joint repair replay

`POST /workflow-versions/validate` evaluates document shape and graph
connectivity with `WorkflowDocumentSchema` before querying the trusted
`workflowPolicyReader`. When a disconnected route prevents graph validation,
mandatory gate, model availability, and per-node cost diagnostics are skipped;
reconnecting that route exposes the policy violations along the newly reachable
graph. The replay suite in
`apps/api/test/workflow-validation-joint-repair.test.ts` exercises this joint
repair sequence against a fixed in-memory policy snapshot using Fastify
injection, without introducing new error codes or policies.

## Replay command

Run only the joint repair test suite with a single worker:

```bash
pnpm --filter @ctr/api exec vitest run test/workflow-validation-joint-repair.test.ts --maxWorkers=1
```

## Replay inputs

### Fixed policy snapshot

Every authorized validation request in the replay reads the same
`WorkflowTenantPolicySnapshot` for the synthetic tenant:

- `requiredGateTypes`: `['budget', 'consensus']`
- `availableModelTurns`:
  - `{ provider: 'mock-a', model: 'review-alpha', modelRevision: '2' }`
  - `{ provider: 'mock-b', model: 'review-beta', modelRevision: '1' }`
- `nodeCostCeilingsMicrousd`:
  - `budget-gate`: `500_000`
  - `review-primary`: `100_000`
  - `review-secondary`: `100_000`

### Synthetic workflow (Revision 1)

The replay starts with `key: 'joint-repair-replay'`, `version: 1`, and seven
nodes:

| Index | Node ID            | Type         | Initial `dependsOn`                      | Initial defect                                                                              |
| ----- | ------------------ | ------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------- |
| `0`   | `start`            | `trigger`    | `[]`                                     | —                                                                                           |
| `1`   | `budget-gate`      | `budget`     | `['start']`                              | Detached from `end`; `maxCostMicrousd: 500_000` (at ceiling)                                |
| `2`   | `review-primary`   | `model_turn` | `['budget-gate']`                        | Detached from `end`; unavailable pin `mock-a/review-alpha@1`; `maxCostMicrousd: 200_000`    |
| `3`   | `review-secondary` | `model_turn` | `['budget-gate']`                        | Detached from `end`; eligible pin `mock-b/review-beta@1`; `maxCostMicrousd: 100_000`        |
| `4`   | `consensus-gate`   | `consensus`  | `['review-primary', 'review-secondary']` | Detached from `end`                                                                         |
| `5`   | `publish`          | `publisher`  | `['start']`                              | Bypasses both `budget-gate` and `consensus-gate`                                            |
| `6`   | `end`              | `finish`     | `['publish']`                            | Leaves `budget-gate`, both model turns, and `consensus-gate` unable to contribute to finish |

## Expected observations

### 1. One-at-a-time joint repair and replay for retained state

Every response returns HTTP `200`, keeps `valid: false` and `complete: false`,
retains the four always-unavailable diagnostics (`tier_mappings_unavailable`,
`independence_unavailable`, `permissions_unavailable`,
`budget_policy_unavailable`) at path `[]`, and records a tenant `allow` audit
for `workflow_validate`.

| Step     | Edit applied using prior diagnostic path                                | `graphValid` | Policy reader called? | Cleared diagnostics                                | Remaining actionable diagnostics and cross-checked paths                                                                                                                                                                                                             |
| -------- | ----------------------------------------------------------------------- | ------------ | --------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rev 1    | Initial disconnected document                                           | `false`      | No (`0` total)        | —                                                  | `invalid_document` at `['nodes']` (`Every node must contribute to the finish node`); `mandatory_gates_unavailable` at `[]`                                                                                                                                           |
| Rev 2    | `end.dependsOn = ['consensus-gate', 'publish']`                         | `true`       | Yes (`1` total)       | `invalid_document`, `mandatory_gates_unavailable`  | `required_gate_not_before_publisher` (`budget` and `consensus`) at `['nodes', '5', 'dependsOn']` (`publish`); `model_turn_unavailable` at `['nodes', '2', 'config']` (`review-primary`); `node_cost_limit_exceeded` at `['nodes', '2', 'config', 'maxCostMicrousd']` |
| Rev 3    | `publish.dependsOn = ['review-primary']`                                | `true`       | Yes (`2` total)       | `required_gate_not_before_publisher` (`budget`)    | `required_gate_not_before_publisher` (`consensus`) at `['nodes', '5', 'dependsOn']`; `model_turn_unavailable` at `['nodes', '2', 'config']`; `node_cost_limit_exceeded` at `['nodes', '2', 'config', 'maxCostMicrousd']`                                             |
| Rev 4    | `publish.dependsOn = ['consensus-gate']`, `end.dependsOn = ['publish']` | `true`       | Yes (`3` total)       | `required_gate_not_before_publisher` (`consensus`) | `model_turn_unavailable` at `['nodes', '2', 'config']`; `node_cost_limit_exceeded` at `['nodes', '2', 'config', 'maxCostMicrousd']`; `independence_unavailable` stays at `[]`                                                                                        |
| Rev 5    | `review-primary.config.modelRevision = '2'`                             | `true`       | Yes (`4` total)       | `model_turn_unavailable`                           | `node_cost_limit_exceeded` at `['nodes', '2', 'config', 'maxCostMicrousd']` (`200_000`)                                                                                                                                                                              |
| Rev 6    | `review-primary.config.maxCostMicrousd = 100_000`                       | `true`       | Yes (`5` total)       | `node_cost_limit_exceeded`                         | None (only the four always-unavailable codes remain; `valid` and `complete` stay `false`)                                                                                                                                                                            |
| Replay 1 | Re-submit original Rev 1 on the same app instance                       | `false`      | No (`5` total)        | Confirms no retained graph or policy state         | Exact match with Rev 1 (`invalid_document` and `mandatory_gates_unavailable` restored)                                                                                                                                                                               |
| Replay 2 | Re-submit original Rev 2 on the same app instance                       | `true`       | Yes (`6` total)       | Confirms no retained policy-clear state            | Exact match with Rev 2 (all four policy diagnostics return at their original paths)                                                                                                                                                                                  |

### 2. Equivalent reordered documents

Reversing the `nodes` array produces equivalent outcomes for Revision 1
(`graphValid: false`, policy reader skipped), Revision 2 (same policy
diagnostics with paths shifted from `publish` index `5` to `1` and
`review-primary` index `2` to `4`, each resolving back to the expected node and
field), and Revision 6 (identical response to the canonical order).

### 3. Unavailable alternatives cannot rescue a route

- **Wrong-provider model tuple:** replacing `review-primary` with
  `review-alternative` pinned to `mock-b/review-alpha@2` (matching model and
  revision of an eligible entry on the wrong provider) keeps gates and costs
  clear but still produces `model_turn_unavailable` at `review-alternative`'s
  `config` path.
- **Eligible backup alongside unavailable turn:** adding an eligible
  `review-backup` (`mock-a/review-alpha@2`) feeding `consensus-gate` while
  keeping unavailable `review-primary` (`mock-a/review-alpha@1`) connected to
  `end` still produces `model_turn_unavailable` at `review-primary`'s `config`
  path.
- **Unrequired gate substitution:** placing a `human` gate before `publish`
  while leaving `consensus-gate` on a sibling branch joining only at `end` still
  produces `required_gate_not_before_publisher` for `consensus` at `publish`'s
  `dependsOn` path.
- **Single-input consensus:** reducing `consensus-gate` to one input fails
  `WorkflowDocumentSchema` (`Consensus requires at least two inputs`), sets
  `graphValid: false`, skips `workflowPolicyReader.read`, and restores
  `mandatory_gates_unavailable`.

### 4. Authorization and failure boundaries

- Missing identity (`null`), missing `workflow_validate` permission, and
  cross-tenant `x-tenant-id` requests all return HTTP `403` without revealing
  `graphValid` or calling `workflowPolicyReader.read`, and record the expected
  security (`unauthenticated`) or tenant (`access_denied` / `tenant_mismatch`)
  deny audit.
- Audit store failure returns HTTP `503` without leaking internal errors,
  evaluating the graph, or calling `workflowPolicyReader.read`.
- Policy reader failure returns HTTP `200` with `graphValid: true`, leaks no
  reader error detail, and restores `mandatory_gates_unavailable`.

## Limits of this offline proof

- This suite runs offline with synthetic workflow documents, Fastify injection,
  a fixed in-memory `WorkflowPolicyReader`, and mocked authorization and audit
  stores.
- `POST /workflow-versions/validate` remains an incomplete diagnostic: `valid`
  and `complete` are always `false`. Even when Revision 6 routes two distinct
  pinned model providers through a reachable `consensus` gate and `budget` gate
  within per-node ceilings, `tier_mappings_unavailable`,
  `independence_unavailable`, `permissions_unavailable`, and
  `budget_policy_unavailable` still prevent certification.
- Reviewer independence and effective tier mappings are not resolved by this
  endpoint; approved tier mappings (#335) and trusted server-side policy
  integration remain required before #460 can certify workflows.
- This proof does not exercise live identity, session/CSRF enforcement,
  production policy storage, PostgreSQL audit persistence, aggregate tenant or
  run budget enforcement, Temporal workflow execution, or workflow activation
  and admission semantics.
