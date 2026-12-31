# Workflow ledger capacity replay evidence

`workflow-ledger-capacity-replay.test.ts` exercises `replayWorkflowGraph` at
both documented limits: 128 workflow nodes and 128 completion records. Its
fan-out fixture has 125 sibling branches converging at a consensus node and a
shared finish descendant. Its chain fixture has 128 nodes from trigger through
finish. Both are valid pinned workflow documents.

The test builds dependency-valid completion prefixes, including full completion,
and compares `ready`, `completed`, `waiting` and `prevented` with an independent
oracle. The oracle walks each node's transitive ancestors and classifies failure
propagation from that closure. Cases include a late failed branch, a failed chain
step, reversed node/dependency/record order, an absent predecessor, and a 129th
ledger record. Every prefix is replayed from its in-memory values and from JSON
round-tripped copies; the original document and ledger are compared with saved
copies to check they were not mutated.

Local evidence is limited to this deterministic unit suite and the repository
checks recorded in the job report. It does not run Temporal, dispatch work,
exercise persistence or concurrency, or establish production performance. The
test covers the maximum node and record counts but does not benchmark all possible
128-node DAG topologies.
