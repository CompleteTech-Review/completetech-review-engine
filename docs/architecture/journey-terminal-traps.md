# JourneyWise terminal traps

`compareJourneyTerminalTraps` compares complete, caller-normalized flow graphs
from two revisions. It reports one deterministic entry state for each newly
reachable closed cyclic group in the head graph. State IDs are stable identities;
the sorted member IDs identify a group across revisions. A group qualifies when
it is a strongly connected component, contains a cycle (including a singleton
self-loop), has no transition to another declared state, and contains no
declared terminal state. Groups unreachable from the explicit start are ignored.

All declared transitions participate, including user-triggered transitions.
Unknown destinations are ignored because they cannot establish reachability or
close a group. A legitimate retry cycle remains unreported when it has a cancel,
success, or other exit. Transition order does not affect group identity, witness
selection, or finding order. Incomplete and ambiguous flows, missing matching
flows, and flows without a valid explicit start are inconclusive. A group that
already existed in the previous graph is not new.

Inputs are bounded to 1,000 flows, 10,000 states, and 20,000 transitions per
revision. IDs and optional source references follow the normalized journey
record constraints; malformed inputs throw `invalid normalized input`. The
internal helper performs no I/O and does not execute a journey. Findings remain
`model_inferred` and describe only caller-supplied graph structure. Callers must
authenticate and bind both graphs, identities, and source locations to their
revisions. This check makes no judgment about product intent and does not apply
automatic-only cycle rules.
