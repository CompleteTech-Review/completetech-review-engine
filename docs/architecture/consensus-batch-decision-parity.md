# Consensus batch decision parity

The parity test feeds one authenticated predecessor roster and an interleaved vote
stream to `evaluateWorkflowConsensusBatch`. It independently passes all findings and
the same votes, without predecessor fields, to `computeAgentDecision`. Each batch
result is reconciled against the whole-review finding evaluation and vote summary by
finding ID, and the blocking identity sets and aggregate vote counts are compared.

Both `all` and `majority` strategies cover an open test-reproduced blocker that every
voter rejects, a regressed runtime-verified blocker with dissent, a resolved blocker,
a low-confidence observation with missing ballots, and an ordinary finding with
dissent. The reproduced blocker remains unresolved in consensus and blocking in the
policy decision despite unanimous rejection. The runtime blocker is accepted by the
majority strategy but still blocks under policy. Missing ballots remain distinct from
explicit votes, and resolved or low-confidence findings do not block.

Consensus acceptance describes whether the configured roster agreed. It does not
grant authority to dismiss a finding or permit a merge: `computeAgentDecision` derives
blocking from the supplied findings and policy while retaining votes as summaries.
This check establishes parity for these offline inputs; it does not authenticate
roster provenance or connect batch evaluation to production workflow execution.
