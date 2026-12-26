# ShipReady enhanced evidence

The existing ShipReady manifest declares artifact provenance at tier 1 and deployment
health at tier 2. Those declarations do not execute either source. The upload admission
path binds approved uploads to an installation, repository and head, but its documented
production prerequisites include a current-head authority and separately established
provenance. See [upload admission](upload-admission.md).

`assessShipReadyEvidence` assesses a trusted snapshot against a trusted review scope,
artifact SHA-256 digest and caller-supplied required evidence names. It rejects mixed
scopes or artifact digests. It reports a missing requirement only for a complete
inventory; an incomplete inventory leaves absence unknown. A missing provenance result
or health observation is unknown. A health observation is labeled `runtime_verified`
only under the caller's contract that it is an authenticated, current runtime
observation for that scope. A failed verification remains failed. The result does not
change readiness policy or supply approvals.

This function does not verify a signature, authorize a source, retrieve an API, or
establish freshness. The integration owner must connect an authorized deployment health
reader and a real attestation verifier, bind their output to the current review and
artifact, and ensure the required evidence and inventory completeness come from trusted
policy and sources. The policy owner must decide the required evidence and trusted
builders. Live API behavior, end-to-end provenance verification and production upload
freshness remain unproven; neither acceptance criterion is fully demonstrated by this
offline projection.
