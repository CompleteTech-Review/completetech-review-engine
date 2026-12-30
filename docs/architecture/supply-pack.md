# SupplyShield offline pack reports

The SupplyShield V1 manifest (`schemas/specialists/agent-supply-shield.v1.json`)
declares `osv-scanner`, `dependency-review-api`, `trivy-filesystem` and `syft`
at Tier 0. The existing tool-pack runner checks exact versions against a
validated pack, and the SARIF normalizer maps trusted Tier 0 output to
`static_tool` evidence. `runSupplyPackReports` connects those pieces for the
OSV-Scanner (`osv-scanner`) and Trivy filesystem (`trivy-filesystem`) portion
only. It does not handle Dependency Review API results or Syft SBOM inventories,
and must never treat a Syft inventory as a SARIF finding.

## Supported input profile

The caller supplies an already validated `pack` (`schemaVersion: 1`), an
admitted `snapshot` (`tenantId`, `reviewRunId`, `headSha`, `snapshotId`,
`contentHash`), `expiresAt`, `changedFiles`, and a non-empty `tools` selection
containing one or both of `osv-scanner` and `trivy-filesystem`. Each selection
must specify:

- a distinct `toolId` declared in `pack.tools` with `normalizer: 'sarif'`,
- an exact `MAJOR.MINOR.PATCH` `version` (up to 64 characters) matching the
  pack declaration,
- a trusted opaque `configurationRef` matching
  `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`,
- an evidence `binding` (`tenantId`, `reviewRunId`, `headSha`, `artifactId`)
  matching the admitted snapshot with a distinct `artifactId` across the
  selection.

No vendor tool versions are pinned in this module; the caller supplies the
pinned versions declared in its validated pack.

## Validation and outcomes

Before dispatching any call to the executor or ingestion ports,
`runSupplyPackReports` clones the request and validates the entire selection,
snapshot, pack declarations, versions, configuration references, and distinct
bindings. Any violation rejects the whole request with
`ToolPackRunnerError('invalid')` and causes no port side effects. Sparse tool
arrays, unknown tools (including `syft` and `dependency-review-api`), duplicate
tool IDs, duplicate artifact IDs, mismatched heads/tenants/runs, missing or
non-SARIF declarations, version mismatches, and invalid configuration references
are all rejected before execution. Invalid `changedFiles` return an individual
`invalid` failure outcome for every selected tool without dispatching. A
pre-aborted `AbortSignal` returns `cancelled` for every selected tool without
dispatching.

Each selected tool is executed via `runToolPackReport`, which attaches
Tier 0 provenance (`{ toolName, toolVersion, tier: 0 }`) and passes the
trusted receipt to ingestion as `toolPack`. Outcomes are returned separately
per tool so one missing, empty, or invalid report cannot appear as a clean scan;
successful siblings keep their receipts and evidence. Failure categories
(`invalid`, `cancelled`, `execution_failed`, `invalid_report`,
`ingestion_failed`) omit underlying error details. Callers expecting both
`osv-scanner` and `trivy-filesystem` must include both in the selection.

## Boundaries and open work

This is an offline integration boundary tested with synthetic executor and
ingestion ports. It does not invent vendor pins, install or execute tools,
fetch vulnerability databases, change egress proxy policy, store Syft SBOMs, or
connect production orchestration. Cancellation is cooperative and does not roll
back ingestion that has already occurred.

Live Tier 0 sandbox execution, vulnerability database proxy allowlisting,
Syft SBOM evidence storage, Dependency Review API integration, and end-to-end
validation remain open for their respective integration and platform owners.
The adapter is not exported from the package entry point; exposing it to other
packages requires a separately scoped integration change.
