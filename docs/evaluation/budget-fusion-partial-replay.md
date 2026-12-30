# Budget fusion partial response replay

[`budget-fusion-partial-replay-v1`](../../fixtures/evaluation/budget-fusion-partial-replay-v1/corpus.json)
exercises incomplete fused responses using the checked-in specialist manifests,
`allocateFusionCalls`, and `runFusionTurnProjection`. Its two-call synthetic budget
covers a missing member, an explicit failed member returned in reverse order, an
attributed finding from a successful sibling, and the required dedicated DataGuard
call left after the fused turn. A third case supplies an invalid finding owner and
checks rejection without retry; the required dedicated call remains outstanding.

The replay compares each case to independently declared expected traces, turn
counts, remaining calls, projected member statuses and outstanding mandatory work.
It preserves the existing Budget optimized smoke fixture's escalation choices.

This is offline evaluation evidence. It does not register a preset, does not invoke models,
automatically retry a failed or missing member, or determine production call costs.
An evaluation owner must provide corpus acceptance and an owner decision is still
needed for operational incomplete-result and budget policy.
