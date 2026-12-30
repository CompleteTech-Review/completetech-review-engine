# Journey transition feedback

`compareJourneyTransitionFeedback` compares two caller-normalized inventories of
pending asynchronous UI states entirely in memory. Records are matched by exact
`(flowId, stepId)` identity, so identical step IDs in separate flows do not
collide.

## Supported inputs

Each inventory specifies a truthful `complete` flag and a list of pending state
records. Each record declares:

- `flowId` and `stepId`: exact non-empty labels (at most 128 characters, no
  surrounding whitespace or control characters). Duplicate `(flowId, stepId)`
  records within one inventory are rejected.
- `loadingIndicators`: declared loading indicators (for example spinner,
  loading message or skeleton).
- `progressFeedback`: declared progress feedback signals (for example progress
  bar or percentage).
- `disabledRepeatActions`: repeat-triggering actions explicitly disabled while
  pending (for example submit or retry).
- `dynamicPresentation` (optional): `'known'` (default) or `'unknown'`.
- `source` (optional): relative file path (at most 512 characters, no leading
  `/` or `..` segments) and positive safe integer line number.

Each inventory is bounded to 5,000 pending states and each signal list to 64
entries. Duplicate signal names within the same category are deduplicated and
sorted deterministically.

## Semantics

Loading indicators, progress feedback and disabled repeat actions are tracked
separately. A state has visible progress feedback when it declares at least one
entry in `loadingIndicators` or `progressFeedback`. Disabling repeat actions
alone does not count as visible progress feedback.

- **Alternate indicator:** If a progress bar is replaced by a loading message, or
  one of multiple indicators remains, the surviving pending state still has a
  visible signal and no loss is reported.
- **Last visible signal lost:** If a surviving pending state had visible feedback
  before and declares none after, `lost-progress-feedback` is reported with the
  previous loading/progress signals, the retained `source` (`after.source`,
  falling back to `before.source`), the before/after `disabledRepeatActions`,
  and a `repeatActionTreatment` summary (`disabled`, `partially-disabled`,
  `no-longer-disabled`, `newly-disabled` or `none-declared`).
- **Removed steps:** Steps present only in `before` are not reported as feedback
  loss; only surviving pending states are evaluated. Steps added in `after` and
  states that already lacked visible feedback in `before` are ignored.
- **Incomplete inventories:** Both sides are validated first; if either has
  `complete: false`, the comparator returns `status: 'inconclusive'` with a
  single `inconclusive` diagnostic (`reason: 'incomplete-inventory'`).
- **Unknown dynamic presentation:** If a surviving pending state loses its last
  declared visible signal while either side marks `dynamicPresentation:
'unknown'`, the comparator emits `inconclusive` (`reason:
'unknown-dynamic-presentation'`) and sets `status: 'inconclusive'` rather than
  claiming a definite loss.

## Limits

Invalid and oversized inputs throw bounded generic errors (`invalid input`,
`invalid journey feedback inventory`, `invalid journey pending state`, or
`invalid or oversized input`). All results and diagnostics are deterministic, do
not mutate caller inputs, and are capped at `model_inferred`.

The helper is internal to `@ctr/evidence` and does not execute UI code, inspect
runtime DOM or CSS visibility, run browser automation, change sandbox execution,
or publish new package exports. Supplying complete normalized inventories and
binding records and source locations to revisions remain caller responsibilities.
