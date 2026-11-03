# Data timestamps

`created_at` is set by the database default on insert and is immutable where the row has
a stable identity. `updated_at` follows one of two policies:

- **Application-owned (default).** Mutable aggregate rows such as tenants,
  organizations, repositories, review runs, publications and ledger accounts are updated
  by their owning service, which must set `updated_at = now()` in the same `UPDATE`.
  The database supplies the initial value but does not overwrite later writes.
- **Trigger-owned (`findings` only).** `findings.updated_at` is maintained by the
  `findings_touch_updated_at` trigger because lifecycle, consensus and human-review paths
  all revise the same row and the timestamp must reflect every revision consistently. The
  trigger overwrites any caller-supplied value on update.

Append-only history tables (evidence, votes, resolution events, consensus revisions,
publications, checks, feedback, suppressions, overrides, usage events and ledger events)
are not updated after insert; their `created_at`/`occurred_at` values are the audit time.

The migration runner applies migrations to `public` by default. `--schema <name>` (or
`--schema=<name>`) targets an existing throwaway schema so tests and local experiments do
not touch the service database. The runner validates the identifier and keeps
`schema_migrations` inside the target schema.
