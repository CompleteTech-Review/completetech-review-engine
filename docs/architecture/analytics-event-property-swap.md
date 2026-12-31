# JourneyWise analytics event property swap detection

`detectAnalyticsEventPropertySwaps` performs an offline comparison of two
caller-normalized `AnalyticsEventCallSiteSnapshot` revisions and identifies
call sites where two retained analytics properties have exchanged their explicit
symbolic source bindings.

## Matching and swap rules

Call sites are matched strictly by `(callSiteId, event, eventVersion)`. Two
unrelated call sites that emit the same event name or version are never
cross-matched, and a call site whose `eventVersion` changes between revisions
is not treated as the same comparison pair.

Within a matched call site, only properties retained in both revisions are
compared. A reciprocal swap is reported when distinct symbolic expression
identities `before[a]` and `before[b]` (`before[a] !== before[b]`) satisfy
`after[a] === before[b]` and `after[b] === before[a]`. Property pairs are
canonicalized in sorted order (`a < b`) so each reciprocal swap is reported
exactly once, retaining both property names, their symbolic bindings, and the
before/after source locations even when both property types remain identical
and schema-valid.

Swaps and diagnostics are sorted deterministically so output does not depend on
input ordering. Input limits, relative POSIX path validation, line bounds, and
identifier checks follow `analytics-event-emissions.ts` and
`analytics-emission-regressions.ts`.

## Exclusions and privacy

- **Ordinary renames** (a property removed and another added) are excluded.
- **Identical source bindings** (two properties sharing the same `bindingId`)
  are excluded.
- **Unchanged bindings** are excluded.
- **One-way reassignments** (non-reciprocal changes such as `a: x -> y`,
  `b: y -> z`) are excluded.
- **Ambiguous spreads**: when either revision marks `hasAmbiguousSpread: true`,
  swap detection is skipped for that call site, an `ambiguous-spread`
  diagnostic is emitted, and overall `status` becomes `inconclusive`.
- **Symbolic identifiers only**: the comparator retains property names,
  explicit `bindingId` identifiers, optional type text, and source locations.
  It never collects, inspects, or serializes runtime payload values.

## Uncertainty and evidence ceiling

When either snapshot sets `complete: false`, an `incomplete-coverage`
diagnostic is recorded for that revision and overall `status` is
`inconclusive`, while determinate swaps for unambiguous matched call sites are
still returned.

All outputs carry `evidenceLevel: 'model_inferred'` and
`validatorVersion: ANALYTICS_EVENT_PROPERTY_SWAP_VERSION`. This is an internal
offline comparison over synthetic or caller-normalized metadata; it does not
execute application code, prove complete extraction coverage, or claim that any
event was sent at runtime.

## Unsupported cases

- Multi-property rotations (3-cycles or longer cycles such as `a -> b -> c -> a`)
  are not reported because only reciprocal two-property swaps are matched.
- Indirect aliasing, helper wrapper indirection, or dataflow where the caller
  cannot supply explicit stable `bindingId` values are not inferred.
- Dynamic object spreads (`hasAmbiguousSpread: true`) are skipped and marked
  inconclusive rather than guessed.
- Runtime payload values and computed string keys are not analyzed.
- Call sites without a stable caller-supplied `callSiteId` or `eventVersion`
  cannot be correlated across revisions.
