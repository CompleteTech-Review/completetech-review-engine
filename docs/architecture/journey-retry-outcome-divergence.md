# Journey retry outcome divergence

`compareJourneyRetryOutcomeDivergence` compares caller supplied, normalized
`JourneyFlowGraph` edges within each flow. A scenario names its flow, starting
state, original action, retry action, maximum retry count, continuation actions,
and terminal state IDs. The baseline follows the original action once and then
the continuation. Each retry comparison follows the original action, inserts
one through `maxRetries` retry actions, and then follows the same continuation.

The analyzer reports only terminal IDs that the retry path can reach and the
baseline cannot. It returns one shortest witness per new terminal, with sorted
destinations and deterministic tie breaking. State names are scoped by `flowId`;
terminal meaning comes only from the supplied IDs, never from labels. Multiple
destinations are retained as possible routes. Cycles are bounded by the retry
count and action sequence length; intermediate state changes that preserve the
terminal outcome do not produce findings.

Inputs allow up to 5,000 graph edges, 250 scenarios, 64 continuation actions,
32 retry actions and 64 terminal IDs per scenario. Labels are non-empty, trimmed
strings of at most 128 characters without control characters. Invalid inputs
throw `invalid journey retry input`; incomplete graph snapshots return
`inconclusive`. The analysis is offline and its evidence remains
`model_inferred`: it does not infer success from a terminal's name, determine
real-world retry behavior, or establish that a browser journey ran. Callers are
responsible for authenticating and binding supplied graphs and scenario data to
the revisions under review.
