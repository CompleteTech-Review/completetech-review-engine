# Journey required step repetition

`compareJourneyRequiredStepRepetition` is an internal, offline comparator in
`@ctr/evidence` that compares caller-normalized journey flows from previous and
head revisions to detect newly unavoidable repetition of a caller-declared
required step on successful paths.

## Model and algorithm

Each required step is declared by the caller as `(flowId, stepId, stateIds)`,
allowing multiple internal states to represent a single step. Entries are counted
from outside the step's state set, including initial entry when `startStateId`
is already inside the step:

- Entering a step state from a state outside the step costs `1`.
- Starting inside the step initializes the entry count to `1`.
- Staying inside the step, leaving the step, or moving between states outside
  the step costs `0`.

For each matched complete flow, required step, and declared success state, the
comparator runs a bounded, cycle-safe layered 0-1 breadth-first search from
`startStateId` to `successStateId`. A finding is emitted only when the minimum
entry count increases from exactly `1` in `previous` to greater than `1` in
`head`. Each finding includes a deterministic minimum-entry, minimum-hop witness
(`stateIds`, `transitions` with `entersStep` and optional `source`, and
`entryStateIds`) independent of input ordering.

## Supported inputs and bounds

- At most `1,000` flows, `10,000` states, `20,000` edges, `5,000` required step
  declarations, and `5,000` success state declarations per comparison.
- Default traversal budget is `200,000` settled nodes per comparison (callers
  may pass a smaller positive safe integer `maxTraversalSteps`). Exhausting the
  budget returns `status: 'inconclusive'` with `traversal_limit_exceeded` so a
  truncated exploration never appears clean.
- Incomplete or ambiguous flows, unknown transition conditions, dangling edges,
  missing `startStateId`, empty declarations, or missing matched success states
  return `status: 'inconclusive'`.
- Unreachable success states in either revision produce no finding.
- Malformed, duplicate, oversized, empty-step, or undeclared-start inputs throw
  `invalid normalized input`. Inputs are not mutated.

## Limitations

- All findings are labeled `model_inferred`. The comparator performs no I/O,
  executes no browser or sandbox journey, registers no new tools, and changes no
  public exports.
- It does not infer which states belong to a business step, whether a path is
  taken by real users, or whether optional retry loops occur in practice.
- Callers must authenticate and bind both revisions, step memberships, success
  state declarations, and source references.

## Rollback

This change adds an internal helper, unit tests, documentation, and a changeset
without modifying existing exports, tool registrations, or runtime wiring. To
roll back, revert the commit adding these files.
