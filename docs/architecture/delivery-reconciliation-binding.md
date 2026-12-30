# Delivery reconciliation binding bridge

`createBoundDeliveryStatusSink` in
`apps/worker/src/delivery-reconciliation-binding.ts` adapts
`DeliveryStatusSink` to a `TenantScopedDeliveryStatusWriter` port for
observations that already have a known ingress delivery.

## Resolution and recheck contract

The bridge requires an injected `DeliveryBindingResolver` that maps an exact
`(app, observationId)` pair to a unique `DeliveryReconciliationBinding`:

- `app`: must equal the observation's app (`'review'` or `'planner'`).
- `observationId`: must equal the observation's positive safe integer REST ID.
- `tenantId`: non-empty, trimmed tenant identifier from trusted authority.
- `ingressDeliveryId`: non-empty, trimmed ingress delivery reference matching
  the webhook delivery stored for that tenant and app.

The bridge reads each observation field once before calling the resolver and
reads each binding field once before rechecking. It passes a fresh query copy
`{ app, observationId }` to the resolver and a fresh seven-field projection
`{ tenantId, app, ingressDeliveryId, observationId, deliveredAt, statusCode, redelivery }`
to the writer. Extra properties on either the observation or the resolved
binding are dropped.

The bridge never infers, formats, or substitutes a webhook GUID from a numeric
REST delivery ID. Unresolved mappings (`null` or `undefined`), invalid
observations, non-object/array results, mismatched `app` or `observationId`,
blank/padded identifiers, or resolver errors reject that sink call so
`observeDeliveriesWithCompleteness` counts `sinkFailed` and continues processing
remaining observations.

## Writer contract against `delivery_reconciliations`

Future durable implementations of `TenantScopedDeliveryStatusWriter` backed by
`delivery_reconciliations` must satisfy the database schema and trigger
invariants defined in `0002_review_schema.sql`, `0019_idempotency_keys.sql`,
and `0023_durable_webhook_ingress.sql`:

- **Tenant isolation and RLS**: `delivery_reconciliations` uses forced
  row-level security keyed by `tenant_context_id()`. The writer must bind
  database session tenant context to `entry.tenantId` (a `uuid` column) before
  writing.
- **Composite foreign key**: `(tenant_id, app_slug, delivery_id)` must match an
  existing row in `webhook_deliveries`, where `app_slug` is `entry.app` and
  `delivery_id` is `entry.ingressDeliveryId`. Two apps sharing the same numeric
  REST `observationId` remain isolated by `(tenant_id, app_slug, delivery_id)`.
- **Immutable identity and idempotency**: `idempotency_key` is unique per
  `(tenant_id, idempotency_key)`, and `preserve_reconciliation_identity()`
  rejects updates that change `tenant_id`, `app_slug`, `delivery_id`,
  `reconciliation_creation_status`, or `reconciliation_keyless`. Repeated calls
  with the same projected values must be a safe no-op (including after a lost
  acknowledgement), and conflicting payloads or bindings for an existing key
  must fail without overwriting earlier evidence.
- **Status mapping**: this bridge does not define new `status` policy or map
  HTTP status codes into `delivery_reconciliations.status`
  (`'pending' | 'reconciled' | 'missing' | 'failed'`). A separate writer or
  policy decision owns that mapping.

## Scope exclusions

This module intentionally excludes:

- Database grants, migrations, or a live PostgreSQL writer implementation.
- Live GitHub App delivery discovery, installation-token resolution, or tenant
  binding lookup against external systems.
- New reconciliation status policy or redelivery/alerting behavior.

Rollback consists of removing `delivery-reconciliation-binding.ts`, its test,
this document, and the changeset, as no runtime entrypoint wires it in yet.
