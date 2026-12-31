# Journey pending repeat actions

`compareJourneyPendingRepeatActions` closes the gap missed by
`compareJourneyTransitionFeedback` when a surviving pending state keeps
visible loading or progress feedback on head but a previously disabled repeat
action is retained and becomes enabled. Everything runs deterministically in
memory without executing a browser or inspecting runtime DOM state.

## Supported inputs

- `before` and `after`: `JourneyFeedbackInventory` values from
  `journey-transition-feedback`, matched by exact `(flowId, stepId)` identity so
  identical step IDs in different flows do not collide.
- `retainedActions`: an explicit `JourneyPendingRepeatActionInventory` with a
  truthful `complete` flag and records declaring:
  - `flowId`, `stepId` and `actionId`: exact non-empty labels (at most 128
    characters, no surrounding whitespace or control characters). Duplicate
    `(flowId, stepId, actionId)` records are rejected.
  - `disabled`: `true`, `false` or `'unknown'`.
  - `dynamicState` (optional): `'known'` (default) or `'unknown'`.
  - `source` (optional): relative file path (at most 512 characters, no leading
    `/` or `..` segments) and positive safe integer line number.

Bounds match `journey-transition-feedback`: at most 5,000 pending states per
state inventory, 64 signals per category, and 10,000 retained action records.

## Semantics

- **Newly enabled repeat action:** For each surviving pending state that still
  declares visible feedback (`loadingIndicators` or `progressFeedback`) on head
  and had entries in `before.disabledRepeatActions`, each action that is also
  present in `retainedActions` with `disabled: false` emits one
  `repeat-action-reenabled-while-pending` observation at `evidenceLevel:
'model_inferred'`.
- **Head location preserved:** Observation `source` uses `retained.source`,
  falling back to `after.source`, then `before.source`.
- **No duplicate-submission inference:** Every observation sets
  `duplicateSubmissionConfirmed: false`. Configuration alone never proves a
  runtime duplicate submission occurred.
- **Removed, renamed and newly added actions:** Actions missing from
  `retainedActions` or absent from `before.disabledRepeatActions` are not
  reported.
- **States losing feedback or removed:** States absent from `after` or without
  visible feedback on head are skipped (`compareJourneyTransitionFeedback`
  covers lost visible feedback).
- **Incomplete inventories:** All three inventories are validated first. If any
  has `complete: false`, the result is `status: 'inconclusive'` with no
  observations and a single `inconclusive` diagnostic (`reason:
'incomplete-inventory'`).
- **Unknown dynamic state or conflicts:** If a matching state or retained action
  has unknown dynamic presentation/state, `disabled: 'unknown'`, or contradicts
  `after.disabledRepeatActions`, the comparator emits an `inconclusive`
  diagnostic (`reason: 'unknown-dynamic-state'` or `'conflicting-action-state'`)
  and marks overall `status: 'inconclusive'`.

## Limits

Invalid and oversized inputs throw bounded generic errors (`invalid input`,
`invalid journey feedback inventory`, `invalid journey pending state`,
`invalid journey pending repeat action inventory`,
`invalid journey pending repeat action`, or `invalid or oversized input`). All
results are deterministic, do not mutate caller inputs, and remain capped at
`model_inferred`.

The helper is internal to `@ctr/evidence`; public package exports are
unchanged. Supplying complete normalized inventories, resolving dynamic control
states, and binding source locations to revisions remain caller
responsibilities.
