import type { TenantDatabase } from './tenant-database.js';

/** Supplied by a trusted resolver for a known tenant and ingress delivery. */
export interface BoundDeliveryStatusRecord {
  tenantId: string;
  app: 'review' | 'planner';
  ingressDeliveryId: string;
  observationId: number;
  deliveredAt: string;
  statusCode: number;
  redelivery: boolean;
}

const statuses = ['pending', 'reconciled', 'missing', 'failed'] as const;
export type DeliveryReconciliationStatus = (typeof statuses)[number];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function validText(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.trim() === value &&
    !value.includes('\0') &&
    !/[\ud800-\udfff]/u.test(value)
  );
}

/** The caller owns status policy and the checked tenant database's lifetime. */
export function createDeliveryStatusWriter(
  database: TenantDatabase,
  mapStatus: (entry: Readonly<BoundDeliveryStatusRecord>) => DeliveryReconciliationStatus,
) {
  if (typeof mapStatus !== 'function') throw new TypeError('A delivery status mapping is required');

  return {
    async record(entry: BoundDeliveryStatusRecord): Promise<void> {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new TypeError('Invalid bound delivery status');
      }
      // Snapshot before calling policy so getters, mutation and extra fields cannot affect the write.
      const {
        tenantId,
        app,
        ingressDeliveryId,
        observationId,
        deliveredAt,
        statusCode,
        redelivery,
      } = entry;
      if (
        typeof tenantId !== 'string' ||
        !UUID.test(tenantId) ||
        (app !== 'review' && app !== 'planner') ||
        !validText(ingressDeliveryId) ||
        !Number.isSafeInteger(observationId) ||
        observationId <= 0 ||
        !validText(deliveredAt) ||
        !Number.isInteger(statusCode) ||
        statusCode < 0 ||
        statusCode > 599 ||
        typeof redelivery !== 'boolean'
      ) {
        throw new TypeError('Invalid bound delivery status');
      }

      const facts = { observationId, deliveredAt, statusCode, redelivery };
      const status = mapStatus({ tenantId, app, ingressDeliveryId, ...facts });
      if (!statuses.includes(status)) throw new TypeError('Invalid reconciliation status');

      const key = `delivery-status:v1:${app}:${observationId}`;
      const values = [tenantId, app, ingressDeliveryId, key, status, JSON.stringify(facts)];
      await database.transaction(tenantId, async (queries) => {
        const inserted = await queries.query(
          `INSERT INTO delivery_reconciliations
             (tenant_id, app_slug, delivery_id, idempotency_key, status, details)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb)
           ON CONFLICT (tenant_id, idempotency_key) DO NOTHING`,
          values,
        );
        if (inserted.rowCount === 1) return;

        // A second READ COMMITTED statement sees the concurrent winner. Current status can advance.
        const match = await queries.query(
          `SELECT 1 FROM delivery_reconciliations
           WHERE tenant_id = $1 AND app_slug = $2 AND delivery_id = $3 AND idempotency_key = $4
             AND reconciliation_creation_status = $5 AND reconciliation_keyless IS FALSE
             AND details = $6::jsonb`,
          values,
        );
        if (match.rowCount !== 1) throw new Error('Delivery status conflict');
      });
    },
  };
}
