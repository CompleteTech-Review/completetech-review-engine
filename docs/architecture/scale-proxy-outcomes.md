# ScaleArchitect Toxiproxy outcomes

`assessScaleArchitectProxyOutcomes` adapts sanitized Toxiproxy experiment observations to the existing ScaleArchitect evidence assessment. An observation contains only a run ID, workload case ID, assertion ID, assertion outcome, and opaque evidence reference. Strict input schemas reject extra fields, including raw proxy URLs, credentials, hostnames and connection details.

The adapter joins observations to a separate caller-supplied trusted run record by run ID. A run must be unique, completed, and scoped to the exact installation, repository and head under review. A configured run or successful setup does not establish an assertion failure. Promotion also requires a separate verified assertion record with exact run, workload case and assertion identities, a finding ID, and explicit verification of both the observed outcome and evidence source. Ambiguous finding associations do not bind. Only a verified failed assertion promotes; passed and inconclusive outcomes do not.

Test-source runs produce `test_reproduced`; runtime-source runs produce `runtime_verified`. The existing assessment supplies evidence references and card and summary text. Incomplete snapshots retain the uncertainty marker, including when no matching assertion was received.

This is an offline adapter. The caller must authorize the review scope, establish that trusted run records and assertion verifications are authoritative, verify current-head freshness and source provenance, and establish completeness. The adapter does not generate fault plans, contact proxies, ingest customer reports, supply credentials, or publish review results. No public export or live ingestion path is added.
