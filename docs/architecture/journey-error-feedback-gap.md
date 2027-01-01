# Journey error feedback gap

`compareJourneyErrorFeedbackGaps` compares two caller-normalized UI flow
inventories entirely in memory to find newly reachable error outcomes from
explicit submit actions where users can return to an editable state without
encountering any declared error feedback.

## Supported inputs

Each inventory specifies a truthful `complete` flag, a list of states, and a
list of transitions. Records are scoped by exact `(flowId, stateId)` and
`(flowId, actionId)` identities so identical IDs in different flows do not
collide.

- **States** declare `flowId`, `stateId`, `editable` (boolean),
  `errorFeedback` (declared feedback identifiers), optional `feedbackKnowledge`
  (`'known'` by default or `'unknown'`), and optional `source`.
- **Transitions** declare `flowId`, `from`, `to`, `actionId`, `kind`
  (`'submit'` or `'automatic'`), optional `outcome` (`'error'` or `'other'`,
  defaulting to `'other'`), and `source` (required for `kind: 'submit'`,
  optional for `kind: 'automatic'`). Both endpoints must exist in the same
  flow.
- **Validation and bounds** match `journey-transition-feedback.ts`: labels are
  non-empty, trimmed, control-character-free, and at most 128 characters;
  sources are relative paths (at most 512 characters, no leading `/` or `..`
  segments) with positive safe integer line numbers; each inventory is bounded
  to 5,000 states, 10,000 transitions, and 64 feedback signals per state.
  Duplicate states and duplicate `(flowId, from, to, actionId, kind, outcome)`
  transitions are rejected. Both inventories are validated even when either side
  has `complete: false`.

## Semantics

For each `(flowId, actionId)` with at least one explicit `submit` transition
carrying `outcome: 'error'` in `after`:

1. Start a breadth-first search from each error-outcome submit transition's
   target state with the pending error active.
2. Track the pending error across `automatic` transitions only, using a visited
   set so recovery cycles terminate without infinite loops.
3. On each reached state:
   - If `feedbackKnowledge` is `'unknown'`, record uncertainty and stop
     exploring that branch.
   - If `errorFeedback` has at least one declared entry, stop exploring that
     branch (the error is observed). Visibility is never inferred from state IDs
     or label text.
   - If `editable` is `true`, record a silent witness path starting at the
     original submit transition's `from` state and ending at this editable
     state.
4. Select one deterministic shortest witness per affected action (shortest
   `witnessPath`, then lexicographical path order, then `submitSource`),
   including the original submit location.
5. Compare against `before`:
   - If `after` has a silent witness and `before` did not (and had no unknown
     feedback on the relevant branches), emit `error-feedback-gap`.
   - If `before` already had a silent witness, skip it (not newly reachable).
   - If `after` has no definite silent witness and either side encountered
     `feedbackKnowledge: 'unknown'`, emit `inconclusive` with
     `reason: 'unknown-feedback'` and set `status: 'inconclusive'`.
   - If either inventory has `complete: false`, return `status: 'inconclusive'`
     with a single `incomplete-inventory` diagnostic.

## Unsupported cases and limits

- No browser execution, runtime DOM/CSS inspection, screen-reader testing, or
  visibility inference from free text or component names.
- Only explicit `submit` transitions with `outcome: 'error'` initiate tracking;
  non-submit user interactions and automatic error generation are not modeled.
- Dynamic or conditional branches whose feedback state is not normalized by the
  caller must be marked `feedbackKnowledge: 'unknown'` or `complete: false`.
- All results and diagnostics are deterministic, do not mutate caller inputs,
  and are capped at `model_inferred`.
- The module is internal to `@ctr/evidence` and does not publish new package
  exports or modify sandbox execution.
