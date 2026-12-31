# Admitted report selection adapter

`createAdmittedEvidenceReportAdapter` is an internal `apps/api` seam for routing
an already accepted upload binding to the existing evidence runtime. It supports
JUnit XML, LCOV, Cobertura XML, ESLint JSON and Vitest JSON. The format is chosen
by one independent server selection record; report contents never choose a
normalizer or establish execution. The server selection supplies the JSON
evidence origin (`caller_claimed`, `model_inferred` or `executed`), and the
adapter validates and passes it through with server supplied provenance and the
selection's changed-file set. The runtime applies the existing format bounds,
validates report structure, attributes changed lines and stores the normalized
artifact. A selection may use `executed` only when execution is independently
established by the authority that creates that server record.

The selection must uniquely match the accepted binding's run, repository name
and ID, installation, artifact and head. Its changed-file set must explicitly be
bound to that same head. Missing, multiple, stale or mismatched selections are
rejected before runtime ingestion, so they cannot reserve metadata or create an
object. The runtime binding remains tenant, review run, head and artifact; the
additional repository and installation values are checked at this adapter
boundary.

This is not wired into `/evidence/uploads`; that registered endpoint and its
SARIF request schema are unchanged. Still open are the authoritative server
source and lifecycle for format selections, changed-file computation and
provenance; the HTTP contract for selecting and transmitting non-SARIF reports;
and integration with the companion Action. Live OIDC, runner execution and
working uploads are not established here. An owner must decide those authority
and HTTP contract questions before a production upload path can call this
adapter.
