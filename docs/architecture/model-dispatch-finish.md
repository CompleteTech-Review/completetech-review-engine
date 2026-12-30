# Model node dispatcher finish forwarding

`createModelNodeDispatcher` forwards the optional `finish` input from
`WorkflowNodeDispatchInput` to `dispatchWorkflowNode` when it is defined.
It reuses the existing built-in finish derivation documented in
[workflow-finish-handler.md](workflow-finish-handler.md) without adding new
approval policy or Temporal wiring.

When `finish` is omitted (`undefined`), the property is omitted from the
forwarded dispatch request so the ordinary `handlers.finish` path (including
inherited handlers) is preserved.

When `finish` is supplied for a ready `finish` node:

- `dispatchWorkflowNode` runs the built-in derivation and bypasses
  `handlers.finish`.
- The model executor is never invoked for the `finish` node and never receives
  the finish decision or raw stored context.
- The returned execution record (`status: 'succeeded'`) stays distinct from
  the product-level `WorkflowStateDecision` in `output` (for example
  `incomplete` when a required specialist is missing or `failed` when a
  required specialist failed).
- Invalid finish inputs such as specialist identity mismatches reject before
  the node is marked terminal in the dispatcher or recorded as succeeded in the
  ledger.
- Replay cannot execute a completed `finish` node twice: the same dispatcher
  instance throws `node_claimed`, and a fresh dispatcher instance given the
  completed record in the pinned ledger returns `already_completed` without
  copying outputs.
