# ShipReady offline health collection

`collectShipReadyEvidence` is a narrow offline adapter around
`assessShipReadyEvidence`. The caller supplies an already authorized review scope,
the expected artifact SHA-256 digest, verified provenance metadata, a release evidence
inventory, and an injected health reader. The collector passes the independently
supplied scope and digest to the reader and retains those values across the asynchronous
read. A response is usable only when its scope and artifact digest match and its
`observedAt` value is no older than the caller's `maxObservationAgeMs` and is not in the
future. A rejected, malformed, stale, old-head, or mismatched response becomes unknown
health without exposing reader diagnostics. Matching unhealthy observations remain
unhealthy.

The adapter does not authorize access, verify provenance signatures, fetch deployment
APIs, decide required evidence, or define release policy. Before calling it, the caller
must authorize each source; verify provenance against its trusted builder policy; bind
that verification to the expected artifact digest and review scope; obtain evidence
items and a completeness flag from trusted sources; and ensure the health reader is
authenticated and reports a current observation for the requested deployment and
artifact. The caller chooses the maximum health observation age appropriate to its
source. `runtime_verified` means the injected reader met this contract; it is not an
independent verification by this collector.

The function returns only the existing assessor's projection. Incomplete inventories
leave absent required evidence unknown, and unavailable health stays unknown. This
offline adapter does not establish live API behavior, signature validity, deployment
authorization, or production freshness.
