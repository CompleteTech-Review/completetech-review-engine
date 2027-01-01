# Admitted report selection consistency

`createAdmittedEvidenceReportAdapter` reads each relevant scalar field from
`input.binding` and the single `input.selections[0]` record once into local
bindings before validating or dispatching. The adapter validates the captured
binding identity (`installationId`, `repositoryId`, `repository`, `reviewRunId`,
`artifactId`, `headSha`) and compares it against the captured selection values,
including `changedFilesHeadSha`.

The captured `format`, `origin`, `repositoryRoot`, and `report.byteLength`
values are used for both byte-limit enforcement and ingest request routing, so
LCOV and Cobertura reports cannot observe one format for the 16 MiB coverage
limit and a different format for parser selection or changed-file head binding,
and JUnit cannot bypass its 8 MiB limit or switch formats across reads. The same
captured `tenantId`, `reviewRunId`, `artifactId`, `headSha`, and `expiresAt`
values populate the ingest request, and the exact selected `changedFiles` and
`provenance` references are forwarded unchanged.

Mismatched initial `headSha`, `repository`, or `changedFilesHeadSha` values
throw `EvidenceRuntimeError('invalid')` before `runtime.ingest` is called, even
if later property reads would match.

The public interface, HTTP route schema, authentication flow, and companion
Action are unchanged. Still open from the underlying upload work are the
authoritative server source and lifecycle for format selections, changed-file
computation, provenance, and the HTTP contract for non-SARIF uploads; an owner
must decide those before production traffic invokes this internal adapter.
