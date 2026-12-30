# Triple consensus offline smoke

The versioned example `workflow-triple-consensus-v1.json` describes three fresh,
parallel model turns followed by an `all` consensus gate and finish. The offline
runner validates the exact fixture shape with `WorkflowDocumentSchema`, hashes the
parsed document for its synthetic replay ledger, and injects turn handlers using
independent copies of the same PR snapshot. Each successful turn's vote is
captured once at settlement, and actual turn completions are recorded in
completion order; `replayWorkflowGraph` classifies the resulting graph. Before
evaluating consensus, the runner rejects any shared result object identity across
every pair of successful branches so aliased callback results cannot count as
independent votes. Distinct objects carrying identical valid votes remain valid.
The runner evaluates one synthetic finding with `evaluateWorkflowConsensus`. A unanimous
vote completes the gate and finish; disagreement or abstention fails the gate,
while a failed turn or missing vote prevents it. Finish is a fixture outcome, not
permission to merge or publish.

The caller supplies trusted canonical model identities and provider fingerprints,
not claims from the workflow document. `validateIndependentVotes` checks all three
vendor pairs and distinct canonical identities before turns and again after they
settle. Any substitution, including an otherwise independent one, invalidates the
run. The runner assumes its selection callback represents the actual choices for
all calls; it cannot detect transient substitutions or authenticate those choices.
The test handlers and clean and changed inputs are synthetic, not the production
corpus or approved vendors. This is not registered as a preset or wired to an
interpreter, authorization, live providers, durable execution or publication.
Provider approvals, canonical identity resolution, production corpus validation,
and the unavailable original specification's critical-change requirements remain
for the owner and engineering to establish before production use.
