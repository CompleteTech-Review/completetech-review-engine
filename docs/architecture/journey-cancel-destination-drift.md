# JourneyWise cancel destination drift checks

`compareJourneyCancelDestinationDrift` is an internal offline helper in
`packages/evidence/src/journey-cancel-destination-drift.ts` that compares
retained cancel actions across two bounded, caller-normalized journey graph
snapshots by journey, stable source state, and stable action identity.

## Behavior

- **Explicit cancellation semantics only:** Only edges explicitly marked
  `cancel: true` are classified as cancel actions. Button labels, translated
  text, and edge identifiers are never inspected to infer cancellation intent.
- **Stable comparison identity:** Actions are matched strictly by
  `(journeyId, sourceStateId, actionId)`. Renaming an edge identifier or
  translating a label without changing the target state produces no finding.
  Same-named states in sibling journeys remain isolated by `journeyId`.
- **Neutral observations:** When a retained cancel action has a single resolved
  unconditional target in both revisions and the target state ID changes, the
  helper emits a `destination-changed` finding with `reachability: 'definite'`,
  keeping both `beforeTargetStateId`/`afterTargetStateId` and
  `beforeSources`/`afterSources`. The helper does not declare the new
  destination incorrect; a product decision is required to judge whether the
  change is intended.
- **Edge-source attribution:** Each record collects deduplicated, sorted source
  locations from the relevant edges and falls back to the source state location
  when no edge source is supplied.
- **Inconclusive outcomes separated from definite changes:**
  - `missing-journey`: The journey exists in only one revision.
  - `incomplete-journey`: Either revision marks the journey `incomplete` or
    `ambiguous`.
  - `removed-action`: A cancel action existed in `previous` and is absent (or
    no longer marked `cancel: true`) in `head`. Newly added cancel actions are
    not retained actions and are ignored.
  - `unresolved-state`: The source state or any target state referenced by a
    retained cancel action is missing from its journey's declared `states`.
  - `ambiguous-target`: Any edge for the action is marked `conditional: true`,
    or more than one distinct target state exists in either revision.
- **Deterministic output:** `findings`, `inconclusive`, target lists, and source
  location lists are sorted lexicographically regardless of input order.

## Bounds and validation

Each revision is bounded to 1,000 journeys, 10,000 states, and 20,000 edges.
Identifiers must match `/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/`, optional source
locations must use a safe relative path (no leading `/`, no `..` segments, at
most 512 characters) and a positive safe integer line, and duplicate journey
IDs, state IDs, or optional edge IDs within a journey are rejected. Validation
runs on all journeys even when marked `incomplete` or `ambiguous`.

## Evidence ceiling

Every finding and inconclusive record carries `evidenceLevel: 'model_inferred'`.
The helper performs no I/O, does not execute browsers or sandboxes, and does not
verify runtime UI behavior. It is not exported from the `@ctr/evidence` package
entrypoint and does not alter tool execution or blocking policy. Callers own
graph normalization, completeness declarations, revision binding, explicit
cancellation flags, stable action identities, source attribution, and any
product decision on whether a destination change is acceptable.
