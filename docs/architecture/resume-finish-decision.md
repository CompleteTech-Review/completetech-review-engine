# Resumed workflow finish decision

`resumePinnedWorkflowNode` accepts an optional `finish` input matching
`WorkflowFinishInput` from `dispatchWorkflowNode`. When `finish` is provided,
resuming a pinned `finish` node uses the same built-in derivation path as direct
dispatch rather than forwarding only `router` and `handlers`.

## Input capture and drift protection

Before awaiting `readPinnedWorkflow`, `resumePinnedWorkflowNode` captures:

- `requiredSpecialists` (copied array elements)
- `decision` (deep-cloned via `structuredClone`)
- `specialistOutputs` (copied `{ nodeId, agentId, required? }` entries)
- `humanReviewRequested` and `hasNotes` flags

After the pinned workflow lookup finishes, it checks that the `finish` reference
and captured fields have not drifted (using `isDeepStrictEqual` for `decision`).
Any mutation—including replacing `finish`, altering the decision, changing the
required roster or mappings, toggling flags, or adding/clearing `finish` during
the lookup—rejects with `Resume inputs changed during pinned workflow lookup`
before dispatch, without invoking handlers or `copyOutput`.

## Dispatch semantics

- When `finish` is present, it is forwarded to `dispatchWorkflowNode`, which
  runs its built-in finish validation and `deriveWorkflowState` path even if a
  generic `handlers.finish` handler was also supplied.
- Duplicate node/agent mappings, identity disagreements between outputs,
  mappings, and `specialist_agent` predecessor configuration, and `required`
  flag mismatches against the roster fail identically to direct dispatch.
- Completed, failed, skipped, and missing required specialists produce the same
  `WorkflowStateDecision` output as direct dispatch.
- An already completed `finish` node returns `already_completed` without copying
  outputs or running finish handlers.
- When `finish` is omitted, generic `handlers.finish` behavior is preserved.

Policy calculation, workflow schemas, and database storage are unchanged.

## Testing

`apps/worker/test/resume-finish-decision.test.ts` uses a synthetic
`TenantDatabase` and real `readPinnedWorkflow` reader to compare direct and
resumed dispatch across completed, failed, skipped, and missing required
specialists, duplicate mappings, identity disagreements, already-completed
replay, lookup-time mutation, and absent `finish` fallback to generic handlers.
