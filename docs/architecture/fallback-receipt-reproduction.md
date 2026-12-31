# Fallback receipt reproduction

`reproduceFallbackDecision` checks a recorded fallback decision using an
independently retained exact fallback list revision, the historical model
availability snapshot, and the reviewer fingerprints excluded at decision time.
The caller also supplies the identity it expects to verify. Tenant, run, stage,
and decision IDs must all match the receipt before any historical list read.

The verifier calls `decideFallbackSubstitution` with the retained list members in
their stored order and the supplied historical inputs. It compares the selected
exact model version, provider fingerprint, and every rejection reference and
reason in order. `reproduced` means those retained inputs produce the receipt
contents. `unavailable_revision` means the pinned historical list cannot be read
or the returned revision does not match its pin. `contradictory_decision` means
ownership differs, the retained inputs are invalid, no candidate is reproduced,
or any recorded decision field differs.

This operation is read-only: it has no receipt writer and never invokes a
provider. The result is evidence only for the inputs supplied to this call. It
does not establish that the list, availability snapshot, reviewer exclusions, or
expected identity were independently retained, authentic, complete, tenant
authorized, or captured at the original decision time. The caller must establish
those evidence boundaries. A changed or incomplete historical input can produce
a contradiction without proving that the original decision was incorrect.
