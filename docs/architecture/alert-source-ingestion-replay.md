# Authorized head alert ingestion replay evidence

`createAuthorizedAlertSource` wraps the existing paginated alert source. For each
page, it checks the trusted single repository Security permission before the source
read and again after it returns. The captured installation, repository and head
scope is used throughout. A permission loss rejects the read with
`AlertPermissionUnavailableError`; cancellation propagates the abort reason.

`ingestHeadScanningAlerts` collects all pages before returning a complete result.
It includes only alert instances whose head matches the captured head, normalizes
them with trusted tool provenance, and deduplicates identical alert identities.
Repeated cursors produce `incomplete`. A source or provenance error rejects the
operation. Earlier pages are never returned as a complete inventory when a later
page fails.

The evidence package integration test composes both existing functions through
synthetic permission and source ports. It feeds the same inventory through layouts
with empty intermediate pages and different placements of a stale instance,
current instance, and replay across a page boundary. It compares normalized SARIF
and complete alert identities across layouts. Additional cases verify that
permission loss prevents the next source read, a later unrelated repository and a
conflicting replay reject with `invalid_provenance`, and cancellation propagates
without producing a complete result. Read counters assert the exact page and
permission-check stopping points.

This test demonstrates the local permission wrapper and ingester contract only.
It does not exercise a GitHub client, real permission changes, authoritative alert
enumeration, persistence, or reconciliation with uploaded SARIF. Opt-in read-only
Security permission for the Review App and the eligible installation set remain
owner decisions; the Planner App permission is not expanded.
