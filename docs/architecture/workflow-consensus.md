# Bounded workflow consensus

The offline `evaluateWorkflowConsensus` operation evaluates one finding against the
`all` or `majority` strategy of a consensus node. The caller supplies the validated
node and an authoritative roster binding each distinct predecessor to a distinct
agent. It must authenticate and validate each record's actual run, node, finding,
predecessor and agent against trusted execution data before calling. This pure
operation checks the supplied bindings, but cannot authenticate them, validate model
independence, establish tenant authorization or check the graph and run. An
untrusted record or a claimed identity alone is not proof. See
[independent vote validation](independent-vote-validation.md).

Exactly one record per predecessor is required, including explicit abstentions.
Duplicate, foreign, mismatched or malformed records and invalid rosters are rejected.
Missing records produce `unresolved`. With complete records, `all` accepts only
unanimous agreement; `majority` requires agreement by more than half of the entire
roster. All other results, including ties, are `unresolved`, not rejection. Sorted
records, separate counts and missing predecessor IDs preserve dissent and abstention
and make the result independent of input order.

The result separately identifies an active blocker with reproduced-test or verified
runtime evidence, regardless of votes and the configured blocking policy. It also
returns `computeAgentDecision` for the supplied finding and policy, including the
votes as summaries. That decision remains the blocking authority: consensus acceptance
is not permission to merge, dismiss a finding or publish. The decision here only
covers the supplied finding; the caller must also evaluate all other findings,
required work, budget and workflow state. In particular, a stricter policy may make
the reproduced-blocker marker true while the decision is non-blocking.

The existing schema and deterministic blocking policy already supplied the strategies
and vote-independent blocking behavior. This adds only the bounded vote evaluation.
Original Product Spec v1.2 §16 remains unavailable, so other policy variants and
comparison with that source remain open for the owner and engineering. This helper
is not connected to an interpreter, persistence, arbitration or publication; those
integrations and live validation remain future work.
