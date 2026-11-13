# Data timestamps

`created_at` is set by the database default on insert. Where a row has a frozen identity
(for example a finding), the identity, owner, run and creation time are immutable.
Append-only history records use `created_at`, `occurred_at`, `observed_at` or `decided_at`
as their audit time.

## `updated_at` policy

- **Trigger-owned timestamps.** `findings.updated_at` is maintained by
  `findings_touch_updated_at` because lifecycle, consensus and human-review paths all
  revise the same row and the value must reflect every revision consistently.
  `usage_ledger_accounts.updated_at` is set by `settle_ledger_usage()` (redefined in
  `0010_ledger_hardening.sql`) when a settlement changes the balance. These are the only
  trigger-maintained `updated_at` columns.
- **Application-owned (default).** Every other table with `updated_at` is updated by its
  owning service, which must set `updated_at = now()` in the same `UPDATE`. This covers
  the tenancy aggregates, pull requests, billing accounts and channels, agent manifests
  and configurations, `github_publications` and `review_checks`. Publications and checks
  remain mutable while GitHub reports progress; there is no generic timestamp trigger.
- **No `updated_at`.** `review_runs` tracks lifecycle through `created_at`, `started_at`
  and `completed_at`. `suppressions` supports insert plus the one-way `revoked_at` update
  and has no `updated_at`. `evidence_artifacts` has an immutable `created_at` and
  one pending-to-ready transition; `expires_at` controls access, not physical erasure.

## Append-only history

The following records are not updated or deleted after insert; mutation triggers reject
it. Their timestamps are audit time, not `updated_at`:
`finding_evidence` (`observed_at`), `finding_votes`, `resolution_events`
(`occurred_at`), `consensus_decisions` (`decided_at`), `feedback_signals`, `audit_events`
(`occurred_at`), `usage_events`, `usage_settlements` and `overrides`.

## Migration CLI

The migration runner applies migrations to `public` by default. `--schema <name>` (or
`--schema=<name>`) targets an **existing** throwaway schema so tests and local
experiments do not touch the service database. The runner validates the identifier,
verifies the schema exists, and keeps `schema_migrations` inside the target schema. A
missing or misspelled schema is rejected rather than falling back to `public`.
