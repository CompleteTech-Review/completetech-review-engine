# Admitted report replay and isolation

The adapter sends a uniquely selected JUnit report to the evidence runtime using
the accepted tenant, review run, head and artifact binding. Repeating the same
delivery with the same trusted selection is idempotent: the runtime returns the
ready metadata and keeps the existing encrypted object. Reusing that identity
with changed bytes, a different normalizer format, or changed trusted file scope
conflicts after normalization. The first object and its recorded attribution
remain authoritative.

Head and repository admissions with identical report bytes use distinct runtime
bindings and therefore receive separate metadata rows and object keys. Download
capabilities bind the tenant, review run, head and artifact; a capability issued
for one binding is denied when presented with another. Repository and
installation identity are checked by the adapter selection before runtime
ingestion. A stale or mismatched selection is rejected without reserving
metadata or creating an object.

These guarantees are exercised offline with the real in-memory evidence runtime,
an in-memory metadata store and object store, and deterministic test key
wrapping. They establish adapter and runtime behavior for this harness. They do
not establish durable database or object-store behavior, live GitHub/OIDC
admission, current-head authority, revocation, or companion Action integration.
The HTTP upload contract and the companion Action remain unchanged.
