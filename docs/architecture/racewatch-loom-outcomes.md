# RaceWatch Loom model outcomes

`projectRaceWatchLoomOutcomes` is an internal, offline adapter from sanitized Loom
case outcomes to the existing RaceWatch finding projection. Its caller supplies a
review scope, findings, a collection completeness flag, and separately trusted
associations binding the review scope, test revision, suite and case name to a
finding fingerprint. Case identity includes both suite and case name, so repeated
names in different suites remain distinct.

The supported outcomes are `counterexample`, `bounded_exploration`,
`budget_exhausted` and `harness_error`. Only one unambiguous `counterexample` for
the current review head and a trusted association becomes a Loom test observation.
Successful bounded exploration means no counterexample was found within the bound;
it does not reproduce a race. Budget exhaustion and harness errors also cannot
reproduce one. Stale revisions provide no evidence. A current result without an
association, conflicting outcomes, and incomplete collections make availability
unknown and suppress promotion. Existing stronger finding levels are retained by
the shared projection.

Sanitized outcomes contain only revision, suite and case identifiers, the outcome
kind, and an opaque reference. Returned references retain only those opaque IDs
associated with accepted counterexamples. Thread traces, schedules, states, source,
and raw program data are unsupported and must be discarded by the adapter that
sanitizes Loom output.

The trusted association and current scoped snapshot are responsibilities of the
caller; this module does not verify how they were established. It does not run
model checking, fetch or upload results, establish producer identity, or publish
RaceWatch findings. Package exports, sandbox execution and live CI integration are
unchanged. The projection's behavior is covered offline and does not prove a live
Loom workflow.
