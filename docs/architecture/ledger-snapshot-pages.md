# Ledger snapshot pages

`collectLedgerMismatch` reads the ledger and authoritative source through injected cursor readers. The caller supplies one tenant ID and one snapshot ID; every page in both streams must repeat that identity. Readers start with a `null` cursor and end only when a page returns `nextCursor: null`. The collector detaches each row before requesting another page, then marks both snapshots complete and passes them to `assessLedgerMismatch`.

Collection is bounded to 100 pages and 50,000 rows per stream by default. Callers may select smaller or larger positive limits, capped at 500 pages and 100,000 rows per stream. A missing or malformed page, identity change, repeated or blank cursor, exceeded bound, thrown reader, or rejected read returns the sanitized unavailable decision with a hold recommendation. The collector never assesses partial data. Balanced legs may span pages and movement keys may interleave; the existing assessment still detects missing movements, duplicate legs and mismatched snapshots.

This is an offline adapter over injected readers. It does not fetch or authenticate data, prove that a snapshot ID represents a common point in time, authorize a tenant, schedule reconciliation, persist or apply a hold, or deliver an alert. Those integration and live-system behaviors remain unproven.
