# Branch dispatch input snapshot

`dispatchWorkflowBranch` snapshots its caller-supplied dispatch inputs synchronously at entry before awaiting the branch handler or any child node. This prevents a caller that reuses or mutates its request object across asynchronous child completions from drifting a running branch onto another digest, admission assertion, copier or callback set.

Captured values:

- The parsed `WorkflowDocument` and `branch.id`
- `contentDigest`, used for both the initial replay check and every subsequent replay and node dispatch
- The validated `event` assertion as a fresh `{ type: 'pull_request', admitted: true }` object
- The `copyOutput` function, `router` callback, a shallow copy of `handlers` when provided, and a copy of `finish` (including its `requiredSpecialists` and `specialistOutputs` entries) when provided
- Copies of `ledger` (and its record entries) and `outputs` (in a null-prototype map)
- The original `signal` reference, preserving live `signal.aborted` semantics so aborting the original controller still stops starting further children and drains already started work even if the caller replaces `input.signal`

No `...input` spread is performed after entry. Existing `copyOutput` isolation, `unavailable` reporting, error collection, cancellation draining and sorted ledger/result ordering are unchanged. No persistence, scheduler or runtime coordinator behavior is added here.
