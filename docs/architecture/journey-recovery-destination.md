# JourneyWise recovery destination checks

`compareJourneyRecoveryDestinations` is an internal offline helper in
`packages/evidence/src/journey-recovery-destination.ts` that compares
explicitly identified error states and their caller-declared allowed recovery
destinations across two bounded, caller-normalized journey graph snapshots.

## Behavior

- **Comparable policies only:** A flow is compared when it exists in both
  revisions with `status: 'complete'` and a valid `startStateId`. An error
  state is compared when both revisions declare `error.allowedDestinations`
  with the same non-empty destination set and the error state is reachable from
  each revision's start state. Changed policies, empty policies, missing or
  incomplete flows, ambiguous flows, and unreachable error states are recorded
  under `inconclusive` and produce no violation findings.
- **Scoped traversal:** Only edges explicitly marked `recovery: true` are
  followed when searching for recovery actions from an error state. Non-recovery
  edges and dangling edges are ignored.
- **First-destination stop:** Traversal stops at the first state reached that
  is either in `allowedDestinations` or marked `destination: true`. Subsequent
  states behind a destination are not traversed, so a wrong form before an
  allowed form is reported as a violation and a state behind an allowed form is
  not flagged through it.
- **Cycles:** Visited-state tracking handles self-loops and multi-node cycles
  without infinite traversal.
- **No label inference:** State IDs and optional `label` metadata are never
  inspected to infer intent.
- **Distinguishing violations:**
  - `wrong-destination`: A new disallowed destination is reachable along
    declared recovery edges in `head` (even when another recovery path survives).
  - `lost-recovery`: At least one destination was reachable in `previous` and
    no destination is reachable in `head`.
- **New violations only:** Disallowed destinations that were already reachable
  in `previous` under the same policy are not re-reported.
- **Reachability:** Unconditional recovery edges yield `definite`; paths that
  rely on `conditional: true` edges yield `possible`.
- **Deterministic output:** Both `findings` and `inconclusive` entries are
  sorted lexicographically regardless of input order.

## Bounds and validation

Each revision is bounded to 1,000 flows, 10,000 states, 20,000 edges, and
10,000 declared allowed destinations. Identifiers must match a safe ASCII
pattern (`/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/`), optional source locations
must use a safe relative path (no leading `/`, no `..` segments, at most 512
characters) and a positive safe integer line, and duplicate flow IDs, state
IDs, or allowed destinations are rejected. Validation runs on all flows even
when a flow is marked `incomplete` or `ambiguous`.

## Evidence ceiling

Every finding and inconclusive record carries `evidenceLevel: 'model_inferred'`.
The helper performs no I/O, does not execute browsers or sandboxes, and does not
verify runtime UI behavior. It is not exported from the `@ctr/evidence` package
entrypoint and does not alter sandbox execution or publication. Callers own
graph normalization, completeness declarations, revision binding, allowed
destination policy declarations, and source attribution.
