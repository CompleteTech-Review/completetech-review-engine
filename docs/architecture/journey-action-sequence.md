# Journey action sequence

`compareJourneyActionSequences` extends JourneyWise beyond single-edge transition loss by
checking whether caller-supplied ordered user journeys still reach an allowed outcome end to end
across two `JourneyFlowGraph` snapshots. All evaluation is internal, offline and in memory.

Each sequence names a unique `id`, a `flowId`, a declared `startState`, an ordered list of
`actions`, and non-empty `allowedOutcomes`. Flow IDs partition state and transition identities,
so shared state labels across distinct flows never collide. Duplicate edges collapse and edge
order does not affect results.

At each step the walker tracks the full set of reachable states rather than picking a single
branch. This means:

- Nondeterministic branching keeps every destination active; if one branch dead-ends or ends in a
  disallowed state while another reaches an allowed outcome, no loss is reported.
- Reconvergent branches collapse into a single state identity.
- Repeated actions and cycles terminate because traversal advances strictly for the supplied
  action sequence length and is guarded by a step budget.
- Changed intermediate states that still reach an allowed outcome are not reported as losses.

Regressions are emitted only for journeys that succeeded in `before`:

- `unreachable-step`: reports the first step index, action and sorted active states where no
  outgoing transition exists in `after`.
- `outcome-changed`: reports that every step stayed reachable in `after`, but none of the final
  states match `allowedOutcomes`.

Non-regression cases stay distinct:

- `preexisting-failure`: the journey already failed in `before` (with `repaired: true` when it
  succeeds in `after`).
- `unknown-input`: the `before` graph does not contain the sequence's `flowId` (`unknown-flow`)
  or `startState` (`unknown-start-state`).
- `inconclusive`: either graph declares `complete: false` (or traversal exceeds the step budget).

Inputs are validated before checking completeness so malformed or oversized fixtures fail
consistently: up to 5,000 edges per graph, 250 sequences, 64 actions per sequence, 64 allowed
outcomes per sequence, 128-character trimmed labels without control characters, and 100,000
total transition steps. Output ordering is deterministic by sequence ID and all claims are
capped at `model_inferred`. This module does not execute external tools, run browsers or modify
package barrel exports.
