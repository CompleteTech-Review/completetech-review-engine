# Bounded finding consensus batches

`evaluateWorkflowConsensusBatch` is an internal core helper for one consensus node,
its complete predecessor roster and an ordered collection of findings sharing one
stream of votes. It returns one existing `WorkflowConsensusResult` per finding, in
finding input order, including findings with no votes. Votes are grouped by finding
ID; each predecessor may vote once per finding and may vote on several findings.

The helper rejects duplicate finding IDs, unknown finding IDs, duplicate ballots,
roster or identity mismatches, and malformed inputs before returning results. An
absent ballot appears in `missingPredecessors`; an explicit `abstain` appears in vote
counts and is not missing. The batch is limited to 128 roster entries, 500 findings
and 50,000 votes.
These limits bound parsed input, partitions and returned results; they do not alter
the policy or authority of the single finding evaluator. The helper is intentionally
not exported from the package entry point or wired into production workflows.
