# Workflow cost-bearing node coverage

`POST /workflow-versions/validate` evaluates per-node cost ceilings against
every cost-bearing node in a graph-valid workflow document whenever a trusted
`workflowPolicyReader` returns a valid tenant snapshot.

## Per-node contract

Cost-bearing node types are the `WorkflowDocumentSchema` node variants whose
`config` schema declares `maxCostMicrousd`:

| Node type          | Cost field               | Checked independently per node? |
| ------------------ | ------------------------ | ------------------------------- |
| `shared_scanner`   | `config.maxCostMicrousd` | Yes                             |
| `specialist_agent` | `config.maxCostMicrousd` | Yes                             |
| `model_turn`       | `config.maxCostMicrousd` | Yes                             |
| `arbitrator`       | `config.maxCostMicrousd` | Yes                             |
| `budget`           | `config.maxCostMicrousd` | Yes                             |
| `re_review`        | `config.maxCostMicrousd` | Yes                             |

For each node in `document.nodes`, the route compares the node's declared
`config.maxCostMicrousd` against `policy.nodeCostCeilingsMicrousd[node.id]`:

- **Exceeded ceiling** (`declared > ceiling`): emits
  `node_cost_limit_exceeded` at
  `["nodes", String(index), "config", "maxCostMicrousd"]`, where `index` is the
  node's position in the submitted `nodes` array. The message names the node ID.
- **Exact equality** (`declared === ceiling`): allowed; no
  `node_cost_limit_exceeded` diagnostic is emitted for that node.
- **Zero ceiling** (`ceiling === 0`): valid in the snapshot; because
  `maxCostMicrousd` is a positive integer in `WorkflowDocumentSchema`, any
  cost-bearing node with a `0` ceiling exceeds it and emits
  `node_cost_limit_exceeded`.
- **No configured ceiling** (`ceiling === undefined`): skipped for that node;
  it emits no `node_cost_limit_exceeded` diagnostic and does not suppress
  diagnostics on other nodes.
- **Order independence**: parallel siblings and sequential turns are checked
  separately using each node's own ID and current array index. Reordering
  `document.nodes` updates diagnostic paths to match the submitted indices
  without changing which node IDs are flagged.

## Interaction with other diagnostics and boundaries

- **No diagnostic loss**: per-node cost ceiling checks run independently of
  `required_gate_missing` and `model_turn_unavailable` checks, so unconfigured
  ceilings, missing mandatory gates, unavailable models, and exceeded ceilings
  are all reported together in a single response.
- **Graph errors short-circuit the reader**: when `WorkflowDocumentSchema`
  rejects the document or graph, `workflowPolicyReader.read` is not called,
  `graphValid` is `false`, and `mandatory_gates_unavailable` remains present.
- **Incomplete activation**: even when every cost-bearing node passes its
  configured ceiling, every required gate is present, and every model turn is
  available, `budget_policy_unavailable` remains in `errors` and both `valid`
  and `complete` remain `false`. Aggregate tenant/run budget policy,
  permissions, activation, and API response fields are unchanged.
