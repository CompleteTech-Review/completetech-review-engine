import { createHash } from 'node:crypto';
import type { DueCursor, IngressMetadata } from './ingress-metadata.js';
import type { TenantDatabase, TenantQueries } from './tenant-database.js';

export interface IngressRecord {
  app: 'review' | 'planner';
  appId: string;
  deliveryId: string;
  event: string;
  contentType: string;
  headers: Readonly<Record<string, string>>;
  rawBody: Buffer;
  digest: string;
  payload: Record<string, unknown>;
  installationId: string;
  repositoryId?: string;
  keyGeneration: 'current' | 'previous';
}
export interface IngressLease {
  reference: { version: 1; id: string };
  tenantId: string;
  owner: string;
  epoch: string;
  attempt: number;
}
export type StoredIngress =
  | { kind: 'ready'; referenceId: string; queued: boolean }
  | { kind: 'unmapped' }
  | { kind: 'conflict' };

// Retry only the delivery identity section when a PostgreSQL lock wait expires.
// A savepoint clears the failed statement without releasing the verified binding
// locks; the surrounding transaction and request deadlines remain authoritative.
async function withDeliveryLockRetry<T>(q: TenantQueries, operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    await q.query('SAVEPOINT ingress_delivery');
    try {
      const result = await operation();
      await q.query('RELEASE SAVEPOINT ingress_delivery');
      return result;
    } catch (error) {
      if (
        attempt >= 2 ||
        !error ||
        typeof error !== 'object' ||
        !('code' in error) ||
        error.code !== '55P03'
      )
        throw error;
      await q.query('ROLLBACK TO SAVEPOINT ingress_delivery');
      await q.query('RELEASE SAVEPOINT ingress_delivery');
    }
  }
}

/** Uses server-owned SQL and verified metadata; no payload is read pre-tenant. */
export function createWebhookInbox(database: TenantDatabase, metadata: IngressMetadata) {
  // Rotate through the ordered key space across bounded passes, including rows
  // that cannot be locked or whose tenant transaction fails.
  let cursor: DueCursor | undefined;
  return {
    async accept(record: IngressRecord, signal?: AbortSignal): Promise<StoredIngress> {
      if (
        !Buffer.isBuffer(record.rawBody) ||
        record.rawBody.length > 25_000_000 ||
        createHash('sha256').update(record.rawBody).digest('hex') !== record.digest
      )
        throw new Error('Invalid ingress record');
      const route = await metadata.resolve(record.app, record.appId, record.installationId, signal);
      if (!route) return { kind: 'unmapped' };
      return database.transaction(
        route.tenantId,
        async (q): Promise<StoredIngress> => {
          await q.query("SET LOCAL lock_timeout = '500ms'");
          const binding = await q.query(
            `SELECT id FROM installations WHERE id=$1 AND tenant_id=$2 AND app_namespace=$3 AND github_app_id=$4 AND github_installation_id=$5 AND suspended_at IS NULL FOR SHARE`,
            [route.installationId, route.tenantId, record.app, record.appId, record.installationId],
          );
          if (binding.rows.length !== 1) return { kind: 'unmapped' };
          if (record.repositoryId !== undefined) {
            const repository = await q.query(
              'SELECT r.id FROM repositories r JOIN repository_installation_bindings b ON b.repository_id=r.id AND b.tenant_id=r.tenant_id WHERE r.tenant_id=$1 AND b.installation_id=$2 AND r.github_repo_id=$3 AND NOT r.archived FOR SHARE OF r,b',
              [route.tenantId, route.installationId, record.repositoryId],
            );
            if (repository.rows.length !== 1) return { kind: 'unmapped' };
          }
          const action =
            typeof record.payload['action'] === 'string' ? record.payload['action'] : null;
          return withDeliveryLockRetry(q, async (): Promise<StoredIngress> => {
            await q.query(
              `INSERT INTO webhook_deliveries (tenant_id,app_slug,delivery_id,event,action,payload,signature_valid,installation_id,github_app_id,raw_body,raw_sha256,retained_headers,key_generation) VALUES ($1,$2,$3,$4,$5,$6,true,$7,$8,$9,$10,$11,$12) ON CONFLICT DO NOTHING`,
              [
                route.tenantId,
                record.app,
                record.deliveryId,
                record.event,
                action,
                record.payload,
                route.installationId,
                record.appId,
                record.rawBody,
                record.digest,
                record.headers,
                record.keyGeneration,
              ],
            );
            const saved = await q.query<{ id: string; matches: boolean }>(
              `SELECT id, (installation_id=$4 AND github_app_id=$5 AND event=$6 AND action IS NOT DISTINCT FROM $7 AND raw_sha256=$8 AND raw_body=$9 AND retained_headers=$10::jsonb) AS matches FROM webhook_deliveries WHERE tenant_id=$1 AND app_slug=$2 AND delivery_guid=$3::uuid FOR UPDATE`,
              [
                route.tenantId,
                record.app,
                record.deliveryId,
                route.installationId,
                record.appId,
                record.event,
                action,
                record.digest,
                record.rawBody,
                record.headers,
              ],
            );
            const delivery = saved.rows[0];
            if (!delivery?.matches) return { kind: 'conflict' };
            await q.query(
              `INSERT INTO webhook_outbox (tenant_id,delivery_id,installation_id,app_namespace) VALUES ($1,$2,$3,$4) ON CONFLICT (delivery_id) DO NOTHING`,
              [route.tenantId, delivery.id, route.installationId, record.app],
            );
            const outbox = await q.query<{ id: string; queued: boolean }>(
              "SELECT id,state='queued' AS queued FROM webhook_outbox WHERE tenant_id=$1 AND delivery_id=$2",
              [route.tenantId, delivery.id],
            );
            if (outbox.rows.length !== 1) throw new Error('Ingress persistence unavailable');
            return {
              kind: 'ready',
              referenceId: outbox.rows[0]!.id,
              queued: outbox.rows[0]!.queued,
            };
          });
        },
        signal,
      );
    },
    async claim(
      options: {
        owner: string;
        limit: number;
        leaseMs: number;
        reference?: { version: 1; id: string };
      },
      signal?: AbortSignal,
    ): Promise<IngressLease[] & { unavailable?: boolean }> {
      if (
        !Number.isInteger(options.leaseMs) ||
        options.leaseMs < 1000 ||
        options.leaseMs > 300_000 ||
        !/^[a-f0-9-]{36}$/.test(options.owner)
      )
        throw new Error('Invalid ingress lease');
      const routes = await metadata.due(
        options.limit,
        options.reference?.id,
        signal,
        options.reference ? undefined : cursor,
      );
      const leases: IngressLease[] & { unavailable?: boolean } = [];
      for (const route of routes) {
        if (signal?.aborted) {
          leases.unavailable = true;
          break;
        }
        if (!options.reference)
          cursor = {
            dueAt: route.dueAt,
            referenceId: route.referenceId,
            cycleUntil: cursor?.cycleUntil ?? route.cycleUntil,
          };
        try {
          const lease = await database.transaction(
            route.tenantId,
            async (q) => {
              await q.query("SET LOCAL lock_timeout = '500ms'");
              const claimed = await q.query<{ id: string; lease_epoch: string; attempts: number }>(
                `UPDATE webhook_outbox SET lease_owner=$2, lease_epoch=lease_epoch+1, lease_until=clock_timestamp()+$3::integer*interval '1 millisecond', attempts=LEAST(attempts::bigint+1,2147483647)::integer WHERE id=(SELECT id FROM webhook_outbox WHERE id=$1 AND state='pending' AND next_attempt_at <= clock_timestamp() AND (lease_until IS NULL OR lease_until<=clock_timestamp()) FOR UPDATE SKIP LOCKED) RETURNING id,lease_epoch,attempts`,
                [route.referenceId, options.owner, options.leaseMs],
              );
              return claimed.rows[0];
            },
            signal,
          );
          if (lease)
            leases.push({
              reference: { version: 1, id: lease.id },
              tenantId: route.tenantId,
              owner: options.owner,
              epoch: lease.lease_epoch,
              attempt: lease.attempts,
            });
        } catch {
          leases.unavailable = true;
          if (signal?.aborted) break;
        }
      }
      if (!options.reference && !signal?.aborted && routes.length < options.limit)
        cursor = undefined;
      return leases;
    },
    async confirm(lease: IngressLease, signal?: AbortSignal): Promise<boolean> {
      return database.transaction(
        lease.tenantId,
        async (q) => {
          const result = await q.query(
            `UPDATE webhook_outbox SET state='queued',queued_at=clock_timestamp(),lease_owner=NULL,lease_until=NULL,last_outcome=NULL WHERE id=$1 AND lease_owner=$2 AND lease_epoch=$3 AND lease_until>clock_timestamp() AND state='pending' RETURNING id`,
            [lease.reference.id, lease.owner, lease.epoch],
          );
          return result.rowCount === 1;
        },
        signal,
      );
    },
    async defer(
      lease: IngressLease,
      retry: { delayMs: number; outcome: 'failed' | 'unknown' },
      signal?: AbortSignal,
    ): Promise<boolean> {
      if (
        !Number.isInteger(retry.delayMs) ||
        retry.delayMs < 10 ||
        retry.delayMs > 86_400_000 ||
        !['failed', 'unknown'].includes(retry.outcome)
      )
        throw new Error('Invalid ingress retry');
      return database.transaction(
        lease.tenantId,
        async (q) => {
          const result = await q.query(
            `UPDATE webhook_outbox SET next_attempt_at=clock_timestamp()+$4::integer*interval '1 millisecond',lease_owner=NULL,lease_until=NULL,last_outcome=$5 WHERE id=$1 AND lease_owner=$2 AND lease_epoch=$3 AND lease_until>clock_timestamp() AND state='pending' RETURNING id`,
            [lease.reference.id, lease.owner, lease.epoch, retry.delayMs, retry.outcome],
          );
          return result.rowCount === 1;
        },
        signal,
      );
    },
  };
}
