# Supply snapshot bundle storage

`runSupplySnapshotBundle` joins the OSV-Scanner and Trivy filesystem report paths
with one Syft SBOM handoff for an admitted snapshot. The scanner reports use
separate artifact IDs and pass through `createEvidenceRuntime`: SARIF is
normalized, encrypted, recorded in runtime metadata, and downloaded through the
runtime capability flow. The stored scanner evidence records each tool version,
configuration reference, head, admitted snapshot and `static_tool` evidence
level.

Syft follows a separate injected storage port. The bundle passes its bounded
opaque bytes and SHA-256 digest to that port and accepts a receipt only when the
acknowledged identity, digest and byte length match. The runtime object store
does not retain these simulated SBOM bytes, and the SBOM receipt is not a
runtime download URL. Tests retain the submitted bytes in an in-memory recorder
to check the acknowledgment; this does not demonstrate durable SBOM storage.

Offline runtime tests cover both scanner downloads, replay of identical inputs,
a malformed scanner report with a downloadable healthy sibling under fresh
bindings, and an SBOM acknowledgment mismatch that leaves scanner outcomes
available. They use synthetic SARIF and unit-only runtime ports. No scans,
vulnerability database access, live storage, authorization, isolation or
production integration are exercised. Integration owners must connect and
validate those controls before using the bundle in live review orchestration.
