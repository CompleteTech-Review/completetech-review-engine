# JourneyWise conditional recovery drift

`compareJourneyRecoveryConditionalDrift` compares the same explicitly declared
retry or return destination for the same reachable error state across complete,
caller-normalized flow revisions. It reports when that destination had an
unconditional route before and remains reachable in the head only by taking at
least one conditional edge. A route that was already conditional, a removed
declaration, or a destination no longer reachable in any way does not produce
this finding; those cases are covered by other recovery-path checks or are not
evidence of this particular drift.

Parallel routes are evaluated independently, so any remaining all-unconditional
route prevents a finding. Cycles and dangling edges are handled by bounded graph
traversal. Each finding includes a deterministic shortest state path and the
conditional transitions on that path as a witness that recovery remains
possible. It describes a lost unconditional guarantee; it does not claim that a
user will get stuck. Terminal and excluded markers retain the
`journey-recovery-paths` graph semantics: both remain ordinary nodes for this
destination reachability analysis, and destinations are checked independently
of whether a successful terminal is reachable. Conditional findings carry
`model_inferred` evidence and may retain the head error state's source.

Only matching flow IDs, error state IDs, destination kinds and destination state
IDs in complete flows are compared. An error state must be reachable from each
revision's explicit start. Incomplete or ambiguous flows, absent matches, and
unreachable errors are inconclusive. Inputs are bounded to 1,000 flows, 10,000
states, 20,000 edges and 10,000 destinations per revision; malformed and
duplicate identifiers or destinations are rejected. The helper is offline and
does not infer conditions from source text or launch a browser.
