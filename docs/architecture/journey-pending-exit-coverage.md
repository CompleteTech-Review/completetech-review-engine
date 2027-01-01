# JourneyWise pending-state exit coverage comparison

`compareJourneyPendingExitCoverage` is an internal, offline comparator in `@ctr/evidence` that extends journey state graph review to detect retained reachable pending states that lose every completion or failure exit while still allowing a cancel action.

## Input contract

The module uses normalized states, transitions, source locations, and entry references consistent with `journey-state-reachability`:

- **State identity and location**: each state is identified by exact `(flowId, id)` and carries a caller-supplied `source` (`JourneyStateSourceLocation`: relative `path`, positive integer `line`, positive integer `column`) plus an explicit `kind` (`'pending' | 'completion' | 'failure' | 'cancelled' | 'other'`).
- **Transitions**: each transition carries `(flowId, from, to, action, kind)` where `kind` is `'transition'` or `'cancel'`, plus an optional `source`. Transitions never cross flow boundaries.
- **Entries**: callers supply `entries` (`JourneyStateReference[]`) independently of the graphs so multiple initial branches per flow can be declared explicitly.
- **Completeness and bounds**: each graph declares `complete: boolean`. Validation enforces identifier syntax (`/^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/`), safe relative source paths without traversal segments, uniqueness of state identities, transition `(flowId, from, to, action)` tuples, and entry references, and structural caps (`5,000` states, `20,000` transitions, `5,000` entries). Malformed, duplicate, or oversized inputs throw even when `complete` is `false`.
- **Traversal budget**: callers may pass an optional `maxTraversalSteps` positive integer capped at `100,000` (default `100,000`).

## Comparison semantics

1. **Inconclusive guards**: if either graph has `complete: false`, any transition references an undeclared `from` or `to` state (`unresolved-transition`), or any declared entry is missing from `before` or `after` (`unknown-entry-state`), the comparator returns `status: 'inconclusive'` with no delta findings.
2. **Entry reachability**: iterative breadth-first search from all declared `entries` collects reachable states in `before` and `after`, supporting multiple initial branches and ignoring unreachable states.
3. **Retained pending states**: only states present with `kind: 'pending'` and reachable from `entries` in both `before` and `after` are evaluated.
4. **Exit search through pending intermediates**: from each candidate pending state, iterative cycle-safe breadth-first search follows only non-cancel transitions (`kind: 'transition'`) through `pending` intermediates until reaching a `completion` or `failure` state. Self-loops and multi-state pending cycles are allowed whenever a completion or failure exit remains reachable. Routes that only reach completion or failure by cancelling and restarting through `'cancelled'` or `'other'` states are excluded.
5. **Deterministic reporting**: when a retained reachable pending state had a completion or failure exit in `before`, has none in `after`, and still has at least one outgoing `kind: 'cancel'` transition on that pending state in `after`, the comparator emits `pending-exit-lost-cancel-only` with the canonical shortest `formerExitPath`, the canonically sorted `remainingCancelOption`, before/after state source locations, `runtimeBehaviorObserved: false`, and `evidenceLevel: 'model_inferred'`. Exhausting the traversal step budget returns `status: 'inconclusive'` with `reason: 'traversal-limit-exceeded'` and no partial findings.

## Limitations

- **Static reachability only**: static graph reachability does not establish observed runtime behavior. A retained exit edge in the graph does not prove that a request resolves, rejects, or times out in production, and a lost static exit does not confirm a live user failure.
- **Caller-supplied normalization**: state kinds, transition kinds, entries, and source locations are trusted as caller-provided inputs; this helper does not parse application source, infer intent from names, or authenticate extraction.
- **Direct cancellation scope**: a remaining cancellation option is checked on outgoing `kind: 'cancel'` transitions declared directly on the evaluated pending state.
- **Evidence ceiling and isolation**: all results and diagnostics are capped at `model_inferred` (`runtimeBehaviorObserved: false`). The helper does not execute a browser, test suite, or sandbox, does not prove CI execution, and is not wired into shared package exports, specialist manifests, or the JourneyWise runtime.
