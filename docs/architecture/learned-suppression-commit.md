# Learned suppression commit boundary

`commitLearnedSuppression` is an infrastructure free operation for a caller that has
explicitly selected one rejected feedback signal. It validates the trusted feedback
record, the trusted finding record and the selection together. Tenant and repository
must agree across both records; the selected tenant, repository, agent and fingerprint
must match the finding; and the feedback and selection must name the same finding,
review run and feedback idempotency key. Only rejected feedback can proceed.

The function creates the finite rule with `createLearnedSuppression` and passes it
together with a reason free audit summary to the injected atomic recorder. The recorder
must commit both records in one transaction and enforce stable idempotency: an
identical retry returns `replayed`, while reuse of the feedback identity with different
content returns `conflict`. A committed or identical replay result is the only result
that includes a matchable rule. Validation conflicts and recorder failures return no
rule. Recorder exceptions are reported as `unavailable` without their error text.

The audit summary includes the audit event ID, action, tenant and repository, finding
and run IDs, feedback idempotency key, agent and fingerprint. It never includes the
feedback reason. The full signal remains part of the suppression provenance passed to
the recorder, so the recorder must keep that provenance out of audit summaries and
logs too.

## Caller responsibilities and local guarantee

This module does not authenticate or fetch records. The caller must establish that
the feedback and finding records came from trusted authoritative sources, that the
feedback belongs to the selected finding and run, that the repository binding is
current, that the caller may request this operation, and that the requested finite
window is allowed by its policy. The function checks consistency of supplied evidence;
it cannot establish its truth. The caller must use a recorder with atomic commit and
durable idempotency semantics. Only after `committed` or `replayed` may it release the
returned rule to matching. Callers remain responsible for revocation and for ensuring
this rule does not filter already published findings.

Offline tests use an in-memory atomic recorder to exercise conflicting event reuse,
lost acknowledgement followed by identical replay, wrong repository, neutral
feedback, recorder failure, expiry and revocation through `matchLearnedSuppression`.
This establishes the local validation and release boundary only. No production
recorder, live feedback source, authorization policy, learning threshold, expiry
duration, database schema or published-finding filter is selected or implemented here.
