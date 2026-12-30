# Offline workflow finish evidence

`dispatchWorkflowNode` supports an opt-in `finish` input for a pinned `finish`
node. The caller supplies the trusted required specialist roster, the existing
`AgentDecision`, and `specialistOutputs`, an explicit list mapping each direct
predecessor node ID to one specialist identity. A mapped predecessor output must
be an object with the same `agentId` and a core specialist status (`completed`,
`failed`, `missing`, or `skipped`). The mapping's optional `required` flag must
agree with the required roster; roster membership is authoritative. A required
roster member without a mapping is derived as missing.

Finish passes those trusted inputs to core `deriveWorkflowState`. A succeeded
ledger record alone never establishes specialist completion: only the mapped
output status does. Duplicate node or specialist mappings, mappings to
non-predecessors, roster duplicates, status errors, and identity mismatches are
rejected. The returned dispatch record describes execution (`succeeded`) while
its output carries the product-level `WorkflowStateDecision`, including
`incomplete` or `failed` outcomes. A caller that needs to act on the product
outcome must inspect the output state.

Replay returns `already_completed` for a finish node whose terminal record is
present, so the built-in derivation is not run again. As with all dispatch,
callers must serialize node execution and atomically save the record and output;
a stale ledger can permit repeated execution. This helper does not publish a
check, introduce decision rules, or register finish in production orchestration.
