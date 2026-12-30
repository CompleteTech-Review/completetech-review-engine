# Bounded consensus node dispatch

`createConsensusNodeHandler` adapts the existing `evaluateWorkflowConsensus` operation
to `dispatchWorkflowNode`. The handler receives the actual consensus node selected
from the validated, pinned workflow and only its direct predecessor outputs. Its
caller must supply an authenticated roster, a finding, and the blocking policy.

The handler takes a detached snapshot of the roster, finding and blocking policy when
it is constructed. Later changes to caller-owned inputs cannot change the finding
evidence, voter identities or blocking threshold used by a dispatch. The roster binds
every direct dependency key to one distinct agent. A present output must be an object
with the roster agent, the pinned finding ID, and an `agree`, `disagree`, or `abstain`
vote. Each vote field is read once; the captured values are used for both validation
and evaluation. The handler derives `predecessorId` from the dependency key, so output
claims cannot choose their own predecessor. An own dependency property whose value is
`undefined` represents a missing vote and remains visible as missing in the evaluator
result. Abstentions are passed through unchanged. Malformed outputs, identity
mismatches, and invalid or duplicate voter rosters fail in the handler and dispatch
returns only its bounded `handler_failed` result.

Both pinned strategies use the evaluator's existing semantics. `all` requires
unanimous agreement; `majority` requires more than half of the full roster. Missing
votes prevent acceptance, abstentions count toward the denominator, and ties remain
unresolved. A reproduced blocker remains explicitly marked and the supplied policy's
blocking decision is returned even when a majority accepts the vote. This handler
does not select strategies or providers, authenticate the roster itself, authorize a
human, or publish a review. The caller owns authentication, output provenance, ledger
and output persistence, and serialization of dispatch. A completed ledger replay
returns `already_completed` before invoking the handler again.
