# JourneyWise error retry loops

`compareJourneyErrorRetryLoops` compares caller-normalized journey snapshots for
matched flows. It reports newly introduced cycles made entirely from explicitly
user-triggered `retry` transitions when the cycle contains a state classified as
`error`, the error was reachable from the flow start in both revisions, and a
`success` or `safe_exit` state reachable from that error in the previous revision
is no longer reachable from it in the head revision. Each finding includes the
sorted cycle state IDs, a deterministic closed retry-cycle witness, and the
formerly reachable destination classifications.

All transitions carry explicit `trigger` (`user` or `automatic`) and `action`
(`retry` or `other`) classifications. Button text and other UI copy are not
inspected. Automatic cycles do not qualify. A route from the cycle to any
classified success or safe exit suppresses a finding, including a multi-step
route through other actions. A state with no outgoing transition is not a cycle.
Unreachable error states, unmatched flows, incomplete or ambiguous snapshots, and
flows without valid explicit starts are inconclusive. Dangling transitions are
ignored. Only complete matched flow graphs are compared.

Inputs are bounded to 1,000 flows, 10,000 states and 20,000 transitions per
revision. IDs are bounded ASCII identifiers; duplicate flow and state IDs and
malformed classifications are rejected with `invalid normalized input`. Results
are deterministically ordered, do not mutate inputs, and carry `model_inferred`
evidence. The helper is offline and internal to `@ctr/evidence`: callers provide
the normalized graphs, classifications, completeness, and revision binding. It
does not execute a browser, establish that classifications are accurate, infer
user intent from text, or prove actual user outcomes. Its evidence cannot
establish whether an application exposes an unmodeled action or destination.
