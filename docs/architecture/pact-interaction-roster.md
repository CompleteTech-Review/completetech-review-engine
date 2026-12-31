# Pact interaction roster gate

`evaluatePactInteractionRoster` is an internal offline gate in `@ctr/review`. It
checks a caller supplied expected roster of `(consumer, provider,
contractRevision, interactionId)` identities against normalized verification
observations before it calls `evaluatePactInteractionVerification`.

The roster is bounded to 2,000 identities and must not repeat an identity.
Observations are grouped by the full tuple, so the same interaction ID in
separate contracts remains distinct and descriptions do not affect coverage.
The gate reports missing expected identities, extra observed identities,
repeated observations, and repeated identities with different statuses as
separate diagnostics. Any coverage discrepancy prevents evaluation. When the
roster is exact and each identity has one observation, the gate sorts results
before evaluation so input ordering does not change output.

For an exact roster, the existing evaluator still requires its complete
snapshot and caller attestations. It uses only explicit current associations to
link a response mismatch to a finding. Pending, setup failure, passed, and
skipped statuses retain their existing distinctions; only a uniquely associated
response mismatch can reproduce a finding.

This helper does not contact a Pact Broker, fetch contracts, run provider
verification, authenticate the roster or observations, or establish trusted
execution. The roster and normalized results must be independently supplied and
validated by a future trusted integration. A successful offline comparison is
not evidence that a real contract was executed or that provider behavior was
verified.
