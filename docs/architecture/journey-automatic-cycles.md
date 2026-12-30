# JourneyWise automatic transition cycles

`compareJourneyAutomaticCycles` compares caller-normalized journey flow graphs
from two revisions (`previous` and `head`) to identify newly introduced cycles
composed entirely of reachable, unconditional automatic UI transitions.
Existing reachability and terminal checks can miss an automatic cycle when the
same flow also contains user actions or alternative paths.

## Input contract

Each revision contains bounded normalized flows:

- At most `1,000` flows, `10,000` total states, and `20,000` total transitions
  per revision.
- Flow and state IDs are ASCII identifiers matching
  `/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/`. Flow IDs are unique within a
  revision; state IDs are unique within their flow and isolated across flows.
- Optional state source references use a relative path (length 1–512, no leading
  `/` or `..` segments), a positive safe integer `line`, and an optional
  positive safe integer `column`.
- Each flow declares an explicit `status` (`complete`, `incomplete`, or
  `ambiguous`), an optional `startStateId`, its `states`, and its explicitly
  typed `transitions`.
- Each transition declares `from`, `to`, `kind` (`automatic`, `user`, or
  `unknown`), and `guard` (`unconditional`, `conditional`, or `ambiguous`).
  Exact duplicate `(from, to, kind, guard)` tuples within a flow are
  deduplicated.

Malformed records or inputs exceeding the bounds throw
`invalid normalized input`.

## Detection rules and determinism

1. Reachability is computed from `startStateId` across all declared transitions
   whose endpoints exist in the flow, so cycles reachable through user actions
   are still inspected.
2. A state enters the automatic successor graph only if it is reachable and has
   exactly one outgoing transition that is both `kind: 'automatic'` and
   `guard: 'unconditional'`, with no other outgoing transitions.
3. Because every node in the automatic successor graph has out-degree 1, cycle
   detection runs in linear time without path enumeration.
4. Each cycle witness is canonicalized by rotating the cycle's distinct state
   IDs so the lexicographically smallest state ID appears first, then repeating
   that ID at the end (for example, `['redirect-a', 'redirect-b', 'redirect-a']`
   or `['loading', 'loading']` for a self-loop).
5. Findings include only cycles present in `head` and absent from `previous`
   for the same `flowId`, sorted by `flowId` and canonical witness.

## Uncertainty and limits

- Flows that are `incomplete`, `ambiguous`, missing from `previous`, or missing
  a declared `startStateId` produce uncertainty entries and no definitive
  findings for that flow.
- Reachable states with `kind: 'unknown'`, `guard: 'ambiguous'`, multiple
  unconditional automatic successors, or an unconditional automatic transition
  mixed with another transition are reported as uncertain rather than producing
  a definitive automatic cycle finding.
- Dangling transitions (endpoints not present in `states`) record a
  `dangling-transition` uncertainty.
- User-driven retry loops and unreachable automatic cycles are not reported.
- The helper is internal to `@ctr/evidence` and performs no I/O or browser
  execution. Every finding and uncertainty carries
  `evidenceLevel: 'model_inferred'` and does not claim an observed browser hang.
- Callers are responsible for authenticating and binding both revisions and
  their source locations to real commits.
