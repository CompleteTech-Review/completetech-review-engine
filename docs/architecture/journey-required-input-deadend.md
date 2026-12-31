# JourneyWise required-input dead-end comparison

`compareJourneyRequiredInputDeadends` is an internal, offline comparator in `@ctr/evidence` that inspects caller-normalized journey graphs for reachable form steps where an action newly requires a field that cannot be supplied on any path from the flow start state.

## Supported subset

- Flows with `status: 'complete'`, a declared `startStateId` present in `states`, no dangling edges, and `fieldInventoryStatus` unset or `'complete'`.
- Explicit `initialFields` available on entry to `startStateId`.
- Explicit `providedFields` supplied on steps before actions on that step execute.
- Explicit `clearedFields` on transitions, clearing a field before arrival at the destination step unless the destination step itself provides that field.
- Action prerequisites declared via `actions[].requiredFields`.
- Conditional edges (`conditional: true`) are treated as possible routes so alternate setup paths are preserved.
- Parallel edges between the same pair of states are evaluated individually so a non-clearing edge preserves availability even if another edge clears the field.

## Algorithm and bounds

For each flow present in both `previous` and `head`, the comparator first collects reachable states from `startStateId`. Then, for each required field on a reachable action independently, it runs an iterative, cycle-safe breadth-first search over `(stateId, hasField)` pairs. A finding (`required-input-unreachable`) is emitted when a reachable action in `head` can only be reached with `hasField = false` and was not already missing that producer in `previous`.

Each finding retains a shortest deterministic `witnessPath` of state IDs from `startStateId` to the affected step without the field, sorted independently of input declaration order. Validation rejects malformed, duplicate, and oversized inputs (`1,000` flows, `10,000` states, `20,000` edges, `20,000` actions, `50,000` field entries). Each individual flow analysis is bounded to `200,000` traversal steps; exhausting that limit throws an error naming the flow, so a truncated comparison cannot appear clean.

## Limitations

- Evaluates each required field independently; it makes no claim about combinations of fields or whether two fields can be satisfied along the same path.
- Flows with `fieldInventoryStatus: 'unknown'`, `status` other than `'complete'`, missing `startStateId`, or dangling edges are skipped so delta claims are never inferred from incomplete inventories.
- All findings are capped at `model_inferred`. The comparator does not execute a browser or sandbox, assert actual user behavior, enforce policy changes, or connect to live integrations or the JourneyWise runtime.
- A flow analysis that exceeds `200,000` traversal steps throws and stops the comparison; callers must handle that bounded-analysis failure.
