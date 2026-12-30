# SupplyShield offline snapshot bundle

`runSupplySnapshotBundle` composes the existing offline SARIF report runner and
opaque Syft SBOM handoff for one admitted snapshot. The caller provides an
already authorized and pinned scanner pack, a separate Syft identity, and
injected scanner execution, evidence ingestion, SBOM execution and storage
ports.

Before dispatch, the bundle checks that the scanner and Syft identities agree
on tenant, review run, head, snapshot ID and content digest. It also requires
valid, distinct artifact IDs across every selected scanner and Syft. A mismatch
rejects the request before any port is called. Scanner evidence and the SBOM
receipt remain separate: scanner output is normalized through the existing
SARIF ingestion path, while SBOM bytes are passed opaquely to storage and are
never returned in the result.

The result reports each scanner outcome and the SBOM outcome independently.
This preserves successful work when a sibling report is invalid or storage
fails. Failure results use fixed reason codes and omit underlying errors. A
pre-aborted signal returns cancelled outcomes without dispatch. Cancellation
after a port starts is cooperative; it cannot roll back a storage operation
already in progress.

## Offline coverage and limits

Synthetic tests cover a full scanner and SBOM success, a swapped snapshot, a
duplicate artifact ID across paths, an invalid scanner report alongside a
storage failure, and cancellation before dispatch. No vulnerability database
is fetched, no tool version or configuration is chosen here, and no live
scanner, storage service, GitHub access, isolation boundary or authorization
decision is exercised. Integration owners must provide and validate those
controls before connecting this boundary to live review orchestration.
