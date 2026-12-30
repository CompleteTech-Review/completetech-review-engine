# Resuming a pinned workflow node

`resumePinnedWorkflowNode` in `@ctr/worker` resumes one node from an authorized
`PinnedWorkflowSelection` and a caller-supplied completion snapshot. It does not
change Temporal registration, workflow activation, database schema or provider
calls.

## How it works

1. Validates that `runId` is non-empty and unpadded, and that both
   `snapshot.ledger` and `snapshot.outputs` are present and bound to the exact
   same `tenantId`, `runId` and `versionId` as the selection and run. Any
   disagreement rejects before opening a database transaction or invoking a
   handler.
2. Loads the immutable workflow version through `readPinnedWorkflow` from
   `@ctr/db`. Newer revisions of the same template key do not affect the pinned
   run because `readPinnedWorkflow` reads only the pinned `versionId` and checks
   its digest, document key, version and stages.
3. Confirms the returned pin matches the selection and the supplied ledger's
   `key`, `version` and `contentDigest`.
4. Passes only the returned `pinned.document` and `pinned.contentDigest` into
   `dispatchWorkflowNode`, along with the bound ledger, outputs, event
   assertion, `copyOutput`, and optional `router` or `handlers`.

Existing dispatch outcomes are preserved unchanged:

- A completed node returns `{ kind: 'already_completed', nodeId }` without
  invoking any handler.
- A ready node whose router or handler is absent returns
  `{ kind: 'unavailable', nodeId, nodeType }` without reading or copying
  dependency outputs.
- A ready node missing a required dependency output rejects before invocation.
- A failed dependency prevents descendants on replay and rejects dispatch before
  invocation.
- A thrown or rejected handler returns a bounded `handler_failed` result with a
  `failed` completion record and without exposing the error message.

## Caller responsibilities

- **Authorization and admission.** Authenticate the tenant, admit the pull
  request event, and supply the run's trusted, previously verified
  `PinnedWorkflowSelection`. The boolean `admitted: true` assertion is not
  authentication.
- **Snapshot binding.** Load saved completion records and outputs from storage
  scoped to the same tenant, run and pinned version. This helper verifies that
  the supplied metadata agrees; it cannot prove the caller did not forge
  metadata around stale or foreign data.
- **Serial dispatch.** Coordinate concurrent workers externally (for example,
  by claiming or locking the run/node). Replay alone cannot prevent duplicate
  execution against a stale snapshot.
- **Atomic persistence.** Persist each returned terminal record and its output
  atomically under the same tenant, run and version bindings, including when a
  node's output is `undefined`. Provide a recovery and idempotency strategy for
  crashes between handler side effects and persistence.
- **Output isolation.** Supply a `copyOutput` implementation that produces an
  independent deep copy (or throws) and does not leave `SharedArrayBuffer`
  bytes shared between handlers and saved snapshots.

## Testing

`apps/worker/test/resume-pinned-node.test.ts` exercises `resumePinnedWorkflowNode`
with a synthetic `TenantDatabase` and the real `readPinnedWorkflow` reader. It
covers restart after a successful trigger, template revision advancing
independently, repeated dispatch of a completed node, unavailable handlers,
missing outputs, mismatched ledgers, failed dependencies, tenant/run/version
binding disagreements, cross-tenant/digest rejections and unadmitted events.
