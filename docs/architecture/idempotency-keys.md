# Idempotency keys

Every state-changing write in the API, orchestrator, publisher and ledger derives its
idempotency key with `deriveIdempotencyKey` from `@ctr/core`. The same logical write must
produce the same key on every retry.

## Inputs

| Field        | Meaning                                                                                                                                                                    |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tenantId`   | Tenant that owns the write.                                                                                                                                                |
| `runId`      | Review run the write belongs to.                                                                                                                                           |
| `deliveryId` | Stable identifier of the logical write or transition. Use the provider delivery ID when one exists; otherwise generate an ID once and persist it before the first attempt. |
| `sourceSha`  | The reviewed commit SHA (40 lowercase hex characters).                                                                                                                     |

The key is `ctr:1:<sha256>`. It is an identifier, not a secret: never put credentials or
customer content in any input.

## Usage

- **Orchestrator** — key each workflow transition. Use the webhook delivery ID as
  `deliveryId`; for internally generated transitions, derive a stable transition ID from
  the run and transition ordinal and persist it.
- **Publisher** — key review, check-run and status writes. Reuse the same `deliveryId` on
  retries so a retry updates the existing review instead of creating another.
- **Ledger** — key reservations, settlements and refunds. A refund is a new logical write
  with its own `deliveryId`; a retry of the same settlement reuses its key.

Persist the key before performing the side effect, store it as `text`, and enforce
uniqueness per tenant (`UNIQUE (tenant_id, idempotency_key)`). A duplicate-key conflict
means the write already happened; re-read the existing row rather than repeating it.

## Versioning

The `ctr:1:` prefix is part of the persisted key. A future key-derivation change requires
a coordinated migration; do not silently change the algorithm.
