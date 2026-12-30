# SignalWatch customer CI evidence

The existing SignalWatch manifest names telemetry integration tests, Grafana
comparisons and Prometheus comparisons as Tier 1 evidence; it assigns no tools to
Tier 2. The shared upload boundary already checks installation, repository and
head on admission, but only accepts SARIF and has an unresolved current-head
and storage race. It does not ingest these telemetry results.

`assessSignalWatchEvidence` is an offline projection over a trusted normalized
snapshot. It checks installation, repository and exact head, rejects undeclared
tools and tiers, and raises a baseline finding only when a reproduced result is
independently correlated to that finding. Test and runtime sources map to
`test_reproduced` and `runtime_verified` respectively. A complete empty
snapshot reports no CI evidence in both card and summary; an incomplete one
reports uncertainty. A nonmatching result is not proof that CI evidence is absent.

The package-private `assessSignalWatchEvidenceForTenant` helper accepts the
trusted review tenant separately from collected observations. It validates every
observation's tenant, including records after an initially matching record,
before removing tenant metadata and delegating to the existing assessment API.
Synthetic Grafana and Prometheus comparisons demonstrate that otherwise
identical installation, repository, head and finding values cannot bridge
tenants. Matching runtime observations still support `runtime_verified`. For an
incomplete collection with unrelated records, both outputs limit the negative
claim to the available records.

The caller must independently authorize the scope and current head, verify CI
origin, tool execution and outcome, establish the finding correlation and know
whether all relevant CI sources were queried. Report-supplied IDs, outcomes and
origin labels do not provide that trust. The projection neither authenticates nor
fetches evidence and is not wired to the runtime, dashboard or summary. Action
maintainers must implement and test telemetry uploads; GitHub integration owners
must implement alert and check-run discovery and trusted correlation. Evidence
and runtime owners must address the upload race, bind the projection to an
authorized review and wire the UI. Tier 2 support requires a declared manifest
contract. Live customer CI and end-to-end acceptance remain unverified.
