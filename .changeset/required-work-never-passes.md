---
'@ctr/core': minor
'@ctr/review': minor
---

Required work that failed or is incomplete never produces a passing check, even when `failureMode` is `fail_open`. A mandatory-affected `incomplete` run keeps `action_required` and a mandatory-affected `failed` run keeps `failure`, and the effective failure mode resolves to `fail_closed`. An `incomplete` run whose decision reports a non-approved outcome that no specific signal explains is treated as mandatory-affected and never passes under `fail_open`, even when optional work is also present. Optional work never explains that state. Optional work keeps its existing `fail_open` and `fail_closed_for_mandatory` behaviour. Those two modes now produce identical gating and effective-mode output; they differ only in the recorded requested mode and the publisher's fail-open wording. Substantive blocking findings, disputes and explicit human review are unchanged. The dry-run summary says when a requested fail-open was not applied.

Compatibility: this is an intentional behaviour change for any caller that relied on `fail_open` to pass required-work failures. The default `fail_closed` mode is unchanged. Risk: such a caller now sees a non-passing check for those runs. Rollback: revert the source change through the normal review and verification gates.
