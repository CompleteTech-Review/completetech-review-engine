# Idempotency keys

State-changing writes that have a review run and a source commit derive their
idempotency key with `deriveIdempotencyKey` from `@ctr/core`. The same logical write must
produce the same key on every retry.

The library applies to writes with `runId` and `sourceSha`. Tenant setup, plan changes,
and some ledger writes do not have those inputs; they need an extended key shape or a
table-specific idempotency column rather than this API.

## Inputs

| Field        | Meaning                                                                                                                                                                                                    |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tenantId`   | Tenant that owns the write.                                                                                                                                                                                |
| `runId`      | Review run the write belongs to.                                                                                                                                                                           |
| `deliveryId` | Stable identifier of **one logical write/row**, not one provider event. A single webhook delivery can produce review, check-run and status rows; namespace or derive a distinct `deliveryId` per row kind. |
| `sourceSha`  | The reviewed commit SHA (40 lowercase hex characters).                                                                                                                                                     |

Identifiers are used verbatim: they are not trimmed or Unicode-normalized, and each is
limited to 200 UTF-16 code units. Any namespaced delivery ID must also stay within that
bound. The canonical preimage is:

```text
JSON.stringify([version, tenantId, runId, deliveryId, sourceSha])
```

The key is `ctr:1:<sha256>`. It is an identifier, not a secret: never put credentials or
customer content in any input.

## Usage

- **Orchestrator** — key each workflow transition. Use the webhook delivery ID when one
  delivery maps to one transition; if it fans out, derive a stable namespaced ID such as
  `<deliveryId>:transition:<name>`.
- **Publisher** — key review, check-run and status rows separately. Reuse the same
  `deliveryId` on retries so a retry updates the existing row for that kind; do not reuse
  one provider delivery ID across kinds, because `github_publications` enforces
  `UNIQUE (tenant_id, idempotency_key)` across all kinds.
- **Ledger** — key reservations, settlements and refunds. A refund is a new logical write
  with its own `deliveryId`; a retry of the same settlement reuses its key. Tables that do
  not have an idempotency-key column (for example `usage_settlements`) need an explicit
  key column before they can adopt this library.

## Pending and completed writes

Persist the key **with a pending state** before performing the side effect, then mark the
row completed after the effect succeeds. A duplicate key means:

- if the existing row is `pending`, reconcile it (the side effect may or may not have
  happened); do not blindly skip it;
- if the existing row is `completed`, treat the retry as done and re-read the row.

An outbox or equivalent reconciliation job should close abandoned `pending` rows.
`github_publications.state` already models pending/published/updated/failed.

This pending → completed pattern applies to tables with mutable state. Append-only
tables such as `finding_votes` and `usage_events` cannot transition from pending to
completed; write an outbox or reconciliation row and insert the immutable event once.

Uniqueness is table-specific: `github_publications` uses
`UNIQUE (tenant_id, idempotency_key)`, while `finding_votes` uses
`UNIQUE (tenant_id, finding_id, idempotency_key)`.

## Versioning and reading stored keys

`IdempotencyKeySchema` validates only the current version emitted by
`deriveIdempotencyKey`. `PersistedIdempotencyKeySchema` accepts any positive version up
to nine digits; `parseIdempotencyKey` validates a stored key and returns its version and
digest. Use those readers for persisted keys.

The prefix is part of the persisted key. A derivation change requires a coordinated
migration and must not silently rewrite existing keys.
