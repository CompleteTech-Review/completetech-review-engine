# Workflow gate policy domain

`capturePolicySnapshot` in `apps/api/src/workflow-validation.ts` now validates
`requiredGateTypes` against the same `GATE_NODE_TYPES` set (`budget`,
`consensus`, `human`) used by the publisher ancestry check. Previously it
accepted every entry in `WORKFLOW_NODE_TYPES`, so a trusted policy naming a
non-gate node type bypassed the ancestry check while still emitting other
policy diagnostics.

When a policy snapshot contains any non-gate node type (alone or mixed with
valid gate types), `capturePolicySnapshot` returns `undefined`. The endpoint
follows its existing failure path, reports `mandatory_gates_unavailable`, and
emits no partial policy diagnostics (`required_gate_missing`,
`required_gate_not_before_publisher`, `model_turn_unavailable`, or
`node_cost_limit_exceeded`). Empty `requiredGateTypes` lists and snapshots with
any subset of `budget`, `consensus`, and `human` continue to be accepted as
diagnostic input.

## Limitations

- This change keeps validation offline and diagnostic-only; `POST
/workflow-versions/validate` continues to return `valid: false` and
  `complete: false` and never certifies activation.
- Policies that intentionally name non-gate node types as required are treated
  as invalid/unavailable until a separate policy model is defined.
- Tier mappings, reviewer independence, permissions, and tenant/run budgets
  remain unavailable on this endpoint.

## Rollback

Revert the change to `apps/api/src/workflow-validation.ts` (and the associated
test, note, and changeset) to restore validation against `WORKFLOW_NODE_TYPES`.
No database migration, wire format change, or background job is involved.
