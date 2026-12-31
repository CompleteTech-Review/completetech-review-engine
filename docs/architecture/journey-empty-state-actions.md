# JourneyWise empty state actions

`compareJourneyEmptyStateActions` compares caller-normalized flow snapshots and
reports a reachable empty state when it loses every previously usable, explicitly
permitted next outcome. State kinds and outcome IDs come from the caller's
observations and normalization. An empty `permittedOutcomes` list represents a
state with no declared next action, including deliberately terminal empty states;
the helper does not assume that every empty screen needs a create action.

A transition edge can participate in graph reachability without action metadata.
To establish an action, an edge must name an outcome permitted by the source
state, be enabled, and point to a declared state. Thus a visible disabled control
does not count. An omitted guard or a `true` guard is usable; `false` is not.
An enabled edge with an `unknown` guard makes the comparison inconclusive when
it could preserve a permitted head outcome. Unknown prior guards do not establish
that the state previously had a usable action. Alternate enabled outcomes keep
the state actionable.

Both snapshots must contain the same flow and state IDs, and both flows must be
complete with the state reachable from the declared start. Incomplete or
ambiguous flows, missing states, unreachable states, and states without previous
permitted usable outcomes produce no finding. IDs and source locations are
validated; duplicate flow IDs, state IDs, and permitted outcomes are rejected.
Inputs are bounded to 1,000 flows, 10,000 states, 20,000 edges, and 10,000
permitted outcomes per revision. Results are ordered by flow and state ID and
carry `model_inferred` evidence.

This private helper consumes synthetic normalized data only. It performs no tool
execution, UI inspection, package export, runtime wiring, or inference from screen
text. Callers own observed state kinds, permitted outcomes, guard evaluation,
completeness declarations, and revision binding.
