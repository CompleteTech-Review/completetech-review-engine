# Consensus and arbitrator equivalence cases

`apps/worker/test/consensus-arbitrator-equivalence.test.ts` runs the same synthetic
finding and vote cases through the public `evaluateWorkflowConsensus` evaluator,
the worker consensus handler dispatched by `dispatchWorkflowNode`, the public
`arbitrateOfflineFinding` function, and its worker dispatch adapter. Expected
outcomes, dissenting identities, and evidence references are stated in the adjacent
JSON fixture; they are not calculated from either implementation.

The cases cover a reproduced blocker with a contrary majority, majority acceptance
with dissent, abstention, a missing independent verifier, and a disputed finding
with valid corroborating evidence. The blocker remains blocking in the consensus
decision even when voting accepts it. A missing verifier yields unresolved human
review. With valid verifier evidence, the arbiter returns a veto and retains the
verifier record. Evidence references are deduplicated and sorted by the dispatch
adapter.

Comparable outputs are the consensus `outcome`, blocker marker, and blocking
decision; and the arbitration decision, human review flag, and evidence references.
Consensus counts, roster and predecessor provenance are specific to the workflow
evaluator. Arbitration dissenters and verifier evidence are specific to the offline
arbitration result. They describe related but different policies and are not
expected to have identical shapes. In particular, an abstention does not count as
agreement in consensus, while arbitration treats only an explicit disagreement as
dissent.

Separate rejection cases check a vote whose claimed agent does not match its
predecessor roster entry and a finding bound to a foreign pinned head. These tests
exercise only local synthetic inputs. They do not establish authenticated run
provenance, model independence, human approval, persistence, or publication.
