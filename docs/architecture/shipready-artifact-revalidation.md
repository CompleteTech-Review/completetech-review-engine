# ShipReady artifact revalidation

`collectShipReadyEvidenceWithArtifactRevalidation` wraps the existing offline health
collector with an injected authoritative artifact reader. The reader supplies the
installation, repository, head SHA and selected artifact SHA-256 digest. The wrapper
requires the first observation to match the requested collection binding before it
starts health collection, then requires a second independent observation to match
after collection finishes. Reader failures return `{ status: 'unavailable',
reason: 'reader_failure' }`. A changed installation, repository or head returns
`scope_changed`; a changed digest on the same scope returns `artifact_changed`. In
each unavailable case the assessment is discarded.

Stable observations preserve the collector's existing provenance, release evidence
and health freshness checks. Health observations outside the configured age window,
including future observations, remain unknown. A rebuilt artifact on the same commit
is detected by its digest even when the head is unchanged.

The two reads narrow the stale evidence window but do not provide an atomic snapshot;
the artifact can change after the final observation. The injected reader must be
authoritative and independently obtain the current binding. This composition does
not authorize access, verify signatures, call deployment or release systems, make
release decisions, or change check-run reading. Tests use synthetic readers and do
not establish live reader authorization or API behavior.
