# Journey required step order

`compareJourneyRequiredStepOrder` compares complete `before` and `after`
normalized journey graphs (reusing the `JourneyRequiredStepBypassRevision` and
`JourneyRequiredStepReference` types from `journey-required-step-bypass.ts`)
for caller-specified ordered milestone pairs `(firstStateId, secondStateId)`.
It is internal to `@ctr/evidence` and performs no I/O.

## Detection model

For each checked `(flowId, entryStateId, successStateId, firstStateId,
secondStateId)` tuple, a bounded breadth-first search tracks first visits using
a four-phase automaton:

- `0`: neither milestone has been visited yet
- `1`: `firstStateId` was visited first (later retries remain `1`)
- `2`: `secondStateId` was visited first (`firstStateId` not yet visited)
- `3`: `secondStateId` was visited first, then `firstStateId` was visited later

An order-reversal finding (`required-step-order-reversed`) is emitted only when
the `after` graph has a path from `entryStateId` to `successStateId` that ends
in phase `3` and the `before` graph has no such witness. Outgoing edges are
sorted lexicographically by `(to, from)` so the returned witness path—including
state source locations and transitions—is deterministic.

Skipped milestones are kept separate in `skipped` (`code: 'milestone-skipped'`,
with `classification: 'pre-existing' | 'new-reachability'`). A path that skips
`firstStateId` or `secondStateId` never enters phase `3` and therefore never
produces an order-reversal finding.

## Validation and limits

Malformed, duplicate, oversized, or identical-milestone inputs throw `invalid
normalized input`. Missing matched flows, `incomplete` or `ambiguous` checked
flows, unknown transition conditions on checked flows, missing entry/success or
milestone state declarations, or hitting the bounded traversal limit return
`status: 'inconclusive'` with no findings. Unrelated flows that are incomplete
do not block checked flows.

All outputs are deterministic, do not mutate caller inputs, and use
`model_inferred` evidence. This helper does not infer business rules, operate a
browser, or claim that a real user executed a reported path.
