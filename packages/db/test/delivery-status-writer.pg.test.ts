import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDeliveryStatusWriter,
  openTenantDatabase,
  runMigrations,
  type BoundDeliveryStatusRecord,
  type TenantDatabase,
} from '../src/index.js';
import { startDisposablePostgres, type DisposablePostgres } from './support/disposable-postgres.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);

describe.runIf(enabled)('delivery status writer on PostgreSQL', () => {
  let fixture: DisposablePostgres;
  let database: TenantDatabase;
  let table: string;
  const writer = () => createDeliveryStatusWriter(database, () => 'pending');

  beforeAll(async () => {
    fixture = await startDisposablePostgres();
    const { admin, worker, schema } = fixture;
    await runMigrations(worker, {
      directory: fileURLToPath(new URL('../migrations/', import.meta.url)),
      schema,
    });
    table = `"${schema}".delivery_reconciliations`;
    const password = randomUUID();
    await admin.query(`CREATE ROLE delivery_status_test LOGIN PASSWORD '${password}'`);
    await admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO delivery_status_test`);
    await admin.query(`GRANT SELECT, INSERT ON ${table} TO delivery_status_test`);
    const url = new URL('postgresql://localhost/postgres');
    url.username = 'delivery_status_test';
    url.password = password;
    url.searchParams.set('host', String(worker.options.host));
    url.searchParams.set('port', String(worker.options.port));
    database = openTenantDatabase({ connectionString: url.toString(), schema, maxConnections: 2 });
  }, 30_000);

  afterAll(async () => {
    try {
      await database?.close();
    } finally {
      await fixture?.close();
    }
  }, 30_000);

  async function seed(
    tenantId: string = randomUUID(),
    app: BoundDeliveryStatusRecord['app'] = 'review',
    ingressDeliveryId: string = randomUUID(),
  ): Promise<BoundDeliveryStatusRecord> {
    const { admin, schema } = fixture;
    await admin.query(
      `INSERT INTO "${schema}".tenants (id, slug, name) VALUES ($1, $2, 'Fixture') ON CONFLICT (id) DO NOTHING`,
      [tenantId, tenantId],
    );
    await admin.query(
      `INSERT INTO "${schema}".webhook_deliveries
        (tenant_id, app_slug, delivery_id, event, payload, signature_valid)
       VALUES ($1, $2, $3, 'push', '{}', true)`,
      [tenantId, app, ingressDeliveryId],
    );
    return {
      tenantId,
      app,
      ingressDeliveryId,
      observationId: 42,
      deliveredAt: '2026-01-01T00:00:00Z',
      statusCode: 503,
      redelivery: false,
    };
  }

  async function rows(tenantId: string) {
    return (
      await fixture.admin.query(
        `SELECT *, xmin::text AS revision FROM ${table} WHERE tenant_id = $1 ORDER BY app_slug, id`,
        [tenantId],
      )
    ).rows;
  }

  it('recovers a lost acknowledgement after status advances and refuses changed evidence', async () => {
    const entry = await seed();
    const other = await seed(entry.tenantId);
    const lost: TenantDatabase = {
      ...database,
      async transaction(tenant, operation) {
        await database.transaction(tenant, operation);
        throw new Error('acknowledgement lost');
      },
    };
    await expect(createDeliveryStatusWriter(lost, () => 'pending').record(entry)).rejects.toThrow(
      'acknowledgement lost',
    );
    await fixture.admin.query(`UPDATE ${table} SET status = 'reconciled' WHERE tenant_id = $1`, [
      entry.tenantId,
    ]);
    const original = await rows(entry.tenantId);
    expect(original).toMatchObject([
      {
        tenant_id: entry.tenantId,
        app_slug: 'review',
        delivery_id: entry.ingressDeliveryId,
        idempotency_key: 'delivery-status:v1:review:42',
        reconciliation_creation_status: 'pending',
        reconciliation_keyless: false,
        status: 'reconciled',
      },
    ]);
    expect(original[0].details).toEqual({
      observationId: 42,
      deliveredAt: entry.deliveredAt,
      statusCode: 503,
      redelivery: false,
    });
    await writer().record(entry);
    for (const changed of [
      other,
      { ...entry, deliveredAt: '2026-01-01T00:00:01Z' },
      { ...entry, statusCode: 502 },
      { ...entry, redelivery: true },
    ])
      await expect(writer().record(changed)).rejects.toThrow();
    const remapped = createDeliveryStatusWriter(database, () => 'reconciled');
    await expect(remapped.record(entry)).rejects.toThrow();
    expect(await rows(entry.tenantId)).toEqual(original);
  });

  it('keeps distinct REST observations for one ingress and requires exact stored facts', async () => {
    const entry = await seed();
    const next = { ...entry, observationId: 43 };
    await writer().record(entry);
    await writer().record(next);
    expect(await rows(entry.tenantId)).toHaveLength(2);
    await fixture.admin.query(
      `UPDATE ${table} SET details = details || '{"extra":true}'::jsonb
       WHERE tenant_id = $1 AND idempotency_key = 'delivery-status:v1:review:42'`,
      [entry.tenantId],
    );
    const original = await rows(entry.tenantId);
    await expect(writer().record(entry)).rejects.toThrow();
    await writer().record(next);
    expect(await rows(entry.tenantId)).toEqual(original);
  });

  it('accepts simultaneous exact retries and retains one winner for competing facts', async () => {
    async function race(a: BoundDeliveryStatusRecord, b: BoundDeliveryStatusRecord) {
      // Require two checked-out transactions even if the pool starts with one warm connection.
      let release!: () => void;
      const ready = new Promise<void>((resolve) => {
        release = resolve;
      });
      let started = 0;
      const synchronized: TenantDatabase = {
        ...database,
        transaction: (tenant, operation) =>
          database.transaction(tenant, async (queries) => {
            if (++started === 2) release();
            await ready;
            return operation(queries);
          }),
      };
      const results = await Promise.allSettled(
        [a, b].map((candidate) =>
          createDeliveryStatusWriter(synchronized, () => 'pending').record(candidate),
        ),
      );
      expect(started).toBe(2);
      return results.map((result) => result.status);
    }

    const entry = await seed();
    expect(await race(entry, entry)).toEqual(['fulfilled', 'fulfilled']);
    expect(await rows(entry.tenantId)).toHaveLength(1);

    const first = await seed();
    const second = { ...first, statusCode: 200 };
    const results = await race(first, second);
    expect([...results].sort()).toEqual(['fulfilled', 'rejected']);
    const winner = results[0] === 'fulfilled' ? first : second;
    expect(await rows(first.tenantId)).toMatchObject([
      { details: { statusCode: winner.statusCode } },
    ]);
  });

  it('rejects missing, wrong-app and foreign-tenant ingress without creating evidence', async () => {
    const entry = await seed();
    const foreign = await seed();
    for (const changed of [
      { ...entry, ingressDeliveryId: randomUUID() },
      { ...entry, app: 'planner' as const },
      { ...entry, ingressDeliveryId: foreign.ingressDeliveryId },
    ])
      await expect(writer().record(changed)).rejects.toThrow();
    expect(await rows(entry.tenantId)).toEqual([]);
    expect(await rows(foreign.tenantId)).toEqual([]);
  });

  it('isolates a shared observation number by app and tenant under forced RLS', async () => {
    const review = await seed();
    const planner = await seed(review.tenantId, 'planner', review.ingressDeliveryId);
    const foreign = await seed();
    for (const entry of [review, planner, foreign]) await writer().record(entry);
    for (const tenantId of [review.tenantId, foreign.tenantId]) {
      const visible = await database.transaction(
        tenantId,
        async (queries) =>
          (
            await queries.query(
              'SELECT tenant_id, app_slug, delivery_id FROM delivery_reconciliations ORDER BY app_slug',
            )
          ).rows,
      );
      const expected = tenantId === review.tenantId ? [planner, review] : [foreign];
      expect(visible).toEqual(
        expected.map((entry) => ({
          tenant_id: tenantId,
          app_slug: entry.app,
          delivery_id: entry.ingressDeliveryId,
        })),
      );
    }
  });
});
