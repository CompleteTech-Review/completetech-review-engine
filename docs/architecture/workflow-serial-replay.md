# Offline serial workflow replay runner

`runWorkflowSerialReplay` drives multiple ready nodes of one pinned DAG serially and offline by composing `replayWorkflowGraph`, `dispatchWorkflowNode` and `commitWorkflowNodeCompletion`. It uses only an injected `WorkflowSerialReplayStore` and caller-supplied synthetic handlers, with no Temporal worker, live publisher or automatic retries.

Before reading storage or invoking any handler, the runner validates the run identifier, pinned selection, document schema, digest format, admitted pull request assertion and `maxSteps` bound. `maxSteps` defaults to `document.nodes.length` and cannot exceed the graph node count, so progress is always bounded by graph size.

Each iteration classifies the current ledger with `replayWorkflowGraph` and selects the first ready node in deterministic lexicographical order that has not already returned `unavailable` during the current call. Executed results are checkpointed with `commitWorkflowNodeCompletion` before the runner advances to the next node. If all remaining ready nodes have unavailable handlers, the runner pauses with `paused_unavailable` without spinning or writing to storage.

When a commit returns `conflict` or `acknowledgement_unknown`, the runner re-reads the authoritative snapshot from `store.readSnapshot`, validates its bindings against the pinned selection, classifies the authoritative ledger with `replayWorkflowGraph` and stops without invoking another node. Callers decide whether and how to resume from the returned `reconciled` state.

`apps/worker/test/workflow-serial-replay.test.ts` covers full serial execution, interruption after routing and restart with a newer template available, pausing when handlers are unavailable, independent branch completion after a failed branch with a blocked descendant, ledger and output parity with uninterrupted execution, conflict and uncertain-outcome reconciliation, and input validation before storage access.
