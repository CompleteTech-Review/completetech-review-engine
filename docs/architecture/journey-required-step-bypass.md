# Journey required step bypass

`compareJourneyRequiredStepBypass` compares caller-normalized journey flows from
previous and head revisions. For each caller-declared required state and terminal
in the same flow, it finds a shortest head path from the explicit start to the
terminal that avoids the required state. A finding is `pre-existing` when such a
path also existed before, and `new-reachability` when it is newly reachable. The
witness includes ordered state IDs and each traversed transition, retaining its
optional source reference. Ties are resolved by the lexicographically smallest
next state ID at each step. Cycles are handled with bounded breadth-first search;
paths are not enumerated.

## Supported inputs

Each revision contains at most 1,000 uniquely identified flows, 10,000 states and
20,000 transitions. Flow, state and reference IDs are bounded ASCII identifiers.
Flows declare `complete`, `incomplete` or `ambiguous` status, an explicit start
state, states and directed transitions. Optional source references contain a
relative path and positive line number. A transition may declare `condition:
'known' | 'unknown'`; known conditional transitions count as possible routes,
while an unknown condition makes comparison inconclusive for its matched flow.
Required states and terminal states are supplied explicitly by the caller and
matched by exact `(flowId, stateId)` identity. The required state may be absent
from the head graph, which supports detection after its removal.

Only complete matched flows with valid starts and declared terminal states can
produce findings. An empty required-step declaration, missing matching flows, a
missing required state in the previous flow, a missing terminal for a required
flow, incomplete or ambiguous matched flows, and unknown transition conditions
produce a single `inconclusive` diagnostic. A terminal that is present but
unreachable from the start produces no bypass finding. Dangling transitions are
ignored because they cannot connect declared states.

## Limits

Malformed, duplicate or oversized normalized inputs throw `invalid normalized
input`, including a start state ID that is not declared in its flow. An omitted
start on a matched flow makes the comparison inconclusive. Results are
deterministic, do not mutate caller inputs, and use `model_inferred` evidence.
The helper is internal to `@ctr/evidence` and performs
no I/O. Callers must authenticate and bind both graphs, the required-step and
terminal declarations, and any source references to revisions. This analysis does
not decide which business steps are mandatory, execute a browser journey, or claim
that a real user took a reported path.
