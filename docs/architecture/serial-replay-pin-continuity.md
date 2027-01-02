# Pin continuity in serial workflow replay

`runWorkflowSerialReplay` captures the caller's primitive selection fields (`tenantId`, `versionId`, `templateKey`, `expectedDigest`) and the admitted pull request assertion (`type: 'pull_request'`, `admitted: true`) once at entry. After validating them, the runner constructs frozen local copies (`pinnedSelection` and `admittedEvent`) and never reads those properties from the caller's objects again.

Every subsequent operation in the call uses those captured values:

- the initial `store.readSnapshot` request and its binding assertion,
- every `dispatchWorkflowNode` call (receiving the frozen `admittedEvent`),
- every `commitWorkflowNodeCompletion` call and the in-memory snapshot update after a commit, and
- every recovery `store.readSnapshot` request and binding assertion after `already_completed`, `conflict` or `acknowledgement_unknown`.

If the caller mutates `selection` or `event` while the initial read or any commit is in flight, or between nodes, the runner ignores the mutation. A snapshot belonging to a replacement tenant or version is rejected with `Completion snapshot binding mismatch` before any node dispatches or commits. On conflict or uncertain commit acknowledgement, the recovery read queries the original `tenantId`, `runId` and `versionId`, and the runner stops without invoking another handler.

## Scope and limits

This protection prevents in-process aliasing mutations to `selection` and `event` within a single `runWorkflowSerialReplay` invocation. It does not prove that the caller obtained the original admission assertion from the trusted boundary, does not enforce cross-process or durable run-start version pinning in storage, and adds no Temporal integration or new persistence format.
