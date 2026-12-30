# Specialist invalid output boundary

The opt-in specialist stage is exercised through `RegistryRuntime` with an owned
synthetic `mock` provider. The provider returns response text, so the test covers
the provider adapter's structured parser and the registry runtime's validation
before the stage checks each finding against the bound agent and head.

Malformed JSON and a schema mismatch fail as incomplete. A schema-valid finding
with a different agent or stale head also fails as incomplete. A response mixing
a valid finding with a schema-invalid finding fails as a whole: the stage returns
no partial findings and does not include provider response text. The test counts
one synthetic provider invocation per response, confirming rejection without a
repair retry. A valid response completes on the same runtime as a control.

This verifies only the synthetic structured specialist invocation path. It does
not change raw text or streaming behavior, provider activation, publication, or
establish live provider conformance.
