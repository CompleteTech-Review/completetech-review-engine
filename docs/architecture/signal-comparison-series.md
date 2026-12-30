# SignalWatch comparison series evidence

`assessSignalComparisonSeriesForTenant` is an offline adapter for normalized
Grafana and Prometheus comparison records. A comparison names its tenant,
installation, repository, head, comparison ID, tool, verification status and
series identities. A trusted association separately binds a finding and
outcome to that same comparison ID and an exact series identity: metric name
plus the complete label map. Label order has no meaning; missing, extra or
different labels do. A matching metric name alone cannot transfer evidence
between series.

Only verified comparisons with an exact associated series are projected into
`assessSignalWatchEvidenceForTenant`. That assessor preserves evidence
references, applies the independent test or runtime source and reproduced
outcome requirements, and returns matching availability text in both card and
summary. Inconclusive comparisons and outcomes, absent links, and unrelated
findings cannot promote a finding. Tenant, installation, repository and head
mismatches are rejected. The adapter returns no metric samples or series labels.

The caller must authenticate and normalize the source data, independently
establish every association, comparison verification status, source and
outcome, authorize the review scope and current head, and determine collection
completeness. The input contract does not prove those facts. This adapter does
not query telemetry services, interpret thresholds, ingest telemetry, or wire
runtime presentation. Customer CI integration, trusted association production,
and live end-to-end behavior remain open.
