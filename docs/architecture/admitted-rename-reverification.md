# Admitted rename re-verification

`admitted-rename-reverification.test.ts` connects the admitted comparison planner
to the offline reconciliation entrypoint. A canonical synthetic capture contains a
rename and separate same-path edits. The planner selects only the overlapping
agent and schedules supplied open finding IDs at the captured head; the test then
uses mock-gateway fingerprints and the captured head contents to observe movement,
scoped absence, reintroduction after a supplied resolved state, and unavailable
content. A divergent merge base produces no plan, so it schedules no verification.

The test demonstrates adapter behavior for supplied inputs. It does not establish
that a caller's prior finding inventory or resolved state is complete or trusted,
and the admitted capture reader does not provide prior cross-run history. A runtime
integration still needs an owner-approved source for authenticated prior findings
and their lifecycle state, plus current authorization and head checks before
effects. Missing or unsupported content remains unknown; absence only yields
`resolved_in_observed_scope` when the prior target was verified and the complete
supplied path content was observed.
