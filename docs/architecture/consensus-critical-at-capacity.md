# Reproduced critical findings at consensus batch capacity

`evaluateWorkflowConsensusBatch` accepts at most
`MAX_CONSENSUS_BATCH_FINDINGS` (500) findings and
`MAX_CONSENSUS_BATCH_VOTES` (50,000) ballots. The capacity regression supplies
both limits exactly, with 100 distinct predecessor and agent assignments for each
finding. The reproduced blocker is positioned first, in the middle and last among
ordinary findings; 51 voters dissent and 49 agree on each. For all three positions,
the consensus outcome remains unresolved, `reproducedBlocker` remains true, and the
independent blocking decision remains true. Returned vote identities retain their
predecessor and agent attribution after interleaving and deterministic sorting.

The focused cases also distinguish missing records from explicit abstentions and
compare an otherwise blocking finding with model-inferred evidence. Its reproduced
marker and blocking decision are both false. Inputs over either capacity limit and a
duplicate assignment at the final ballot are rejected as a whole; the batch function
returns no partial result.

This verifies the current offline `all`/`majority` consensus evaluator and blocking
policy at the documented batch bounds. The batch function requires an authenticated
roster and validated vote identities from its caller; it does not authenticate them,
validate model independence, or establish tenant authorization. It does not change
the workflow schema or published behavior. Runtime integration and the unavailable
Product Spec v1.2 §16 comparison remain open as described in
[`workflow-consensus.md`](workflow-consensus.md).
