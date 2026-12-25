import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPaymentEventStore, runMigrations, type PaymentEventStore } from '../src/index.js';
import { assertPaymentIngestionRole, openPaymentEventStore } from '../src/payment-events.js';
import { startDisposablePostgres, type DisposablePostgres } from './support/disposable-postgres.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
let schema: string;

describe.skipIf(!enabled)('payment event store on PostgreSQL', () => {
  let pool: Pool;
  let fixture: DisposablePostgres;
  let restricted: Pool;
  let guarded: PaymentEventStore;
  let store: PaymentEventStore;

  beforeAll(async () => {
    fixture = await startDisposablePostgres();
    schema = fixture.schema;
    pool = fixture.admin;
    await runMigrations(fixture.worker, {
      directory: fileURLToPath(new URL('../migrations', import.meta.url)),
      schema,
    });
    // Admin access below verifies retention semantics only, not service-role ingestion.
    store = createPaymentEventStore(pool, { schema });
    const password = randomUUID();
    await pool.query(`CREATE ROLE payment_ingest_test LOGIN PASSWORD '${password}'`);
    await pool.query(`GRANT USAGE ON SCHEMA "${schema}" TO payment_ingest_test`);
    await pool.query(
      `GRANT SELECT,INSERT ON "${schema}".payment_provider_events,"${schema}".reconciliation_records TO payment_ingest_test`,
    );
    const url = new URL('postgresql://localhost/postgres');
    url.username = 'payment_ingest_test';
    url.password = password;
    url.searchParams.set('host', String(fixture.worker.options.host));
    url.searchParams.set('port', String(fixture.worker.options.port));
    restricted = new Pool({ connectionString: url.toString(), max: 1 });
    guarded = openPaymentEventStore({ connectionString: url.toString(), schema });
  }, 30_000);

  afterAll(async () => {
    await guarded?.close();
    await restricted?.end();
    await fixture?.close();
  });

  const count = async (table: string, column: string, value: string) =>
    Number(
      (
        await pool.query(`SELECT count(*)::int AS n FROM "${schema}".${table} WHERE ${column}=$1`, [
          value,
        ])
      ).rows[0].n,
    );

  it('persists an unattributed event once, even under concurrent replays', async () => {
    const providerEventId = `evt_${randomUUID().replaceAll('-', '')}`;
    const input = {
      provider: 'stripe' as const,
      providerEventId,
      eventType: 'invoice.paid',
      payload: { id: providerEventId, object: { amount: { minor: 1500, currency: 'USD' } } },
    };
    const results = await Promise.all(Array.from({ length: 6 }, () => store.recordEvent(input)));
    expect(results.filter((result) => result.outcome === 'recorded')).toHaveLength(1);
    expect(new Set(results.map((result) => result.id)).size).toBe(1);
    expect(results.filter((result) => result.outcome === 'duplicate')).toEqual(
      Array.from({ length: 5 }, () => ({
        outcome: 'duplicate',
        id: results[0]!.id,
        status: 'received',
      })),
    );
    expect(await count('payment_provider_events', 'provider_event_id', providerEventId)).toBe(1);
    const row = (
      await pool.query(
        `SELECT tenant_id, status, payload FROM "${schema}".payment_provider_events WHERE provider_event_id=$1`,
        [providerEventId],
      )
    ).rows[0];
    expect(row).toMatchObject({ tenant_id: null, status: 'received', payload: input.payload });
    await expect(
      store.recordEvent({ ...input, eventType: 'charge.refunded' }),
    ).rejects.toMatchObject({ reason: 'conflict' });
  });

  it('returns the retained status for every allowed event state', async () => {
    for (const status of ['received', 'processing', 'processed', 'ignored', 'failed'] as const) {
      const input = {
        provider: 'stripe' as const,
        providerEventId: `evt_${randomUUID()}`,
        eventType: 'invoice.paid',
        payload: { statusTest: status },
      };
      const first = await store.recordEvent(input);
      if (status === 'processed') {
        await pool.query(
          `UPDATE "${schema}".payment_provider_events SET status='processing' WHERE id=$1`,
          [first.id],
        );
      }
      if (status !== 'received') {
        await pool.query(`UPDATE "${schema}".payment_provider_events SET status=$1 WHERE id=$2`, [
          status,
          first.id,
        ]);
      }
      const replays = await Promise.all(Array.from({ length: 3 }, () => store.recordEvent(input)));
      expect(replays).toEqual(
        Array.from({ length: 3 }, () => ({ outcome: 'duplicate', id: first.id, status })),
      );
    }
  });

  it('refuses a reused event key with a changed payload or attribution', async () => {
    const tenantId = randomUUID();
    await pool.query(`INSERT INTO "${schema}".tenants(id,slug,name) VALUES($1,$2,'Synthetic')`, [
      tenantId,
      tenantId,
    ]);
    const input = {
      provider: 'stripe' as const,
      providerEventId: `evt_${randomUUID()}`,
      eventType: 'invoice.paid',
      payload: { amount: 3, nested: { a: 1, b: 2 } },
    };
    await store.recordEvent(input);
    await expect(
      store.recordEvent({ ...input, payload: { nested: { b: 2, a: 1 }, amount: 3 } }),
    ).resolves.toMatchObject({ outcome: 'duplicate' });
    for (const changed of [
      { ...input, tenantId },
      { ...input, payload: { amount: 4 } },
    ])
      await expect(store.recordEvent(changed)).rejects.toMatchObject({ reason: 'conflict' });
  });

  it('checks restrictive credentials while keeping NULL-tenant ingestion quarantined', async () => {
    await expect(assertPaymentIngestionRole(pool, schema)).rejects.toMatchObject({
      reason: 'unsafe_role',
    });
    await expect(assertPaymentIngestionRole(fixture.worker, schema)).rejects.toMatchObject({
      reason: 'unsafe_role',
    });
    await expect(assertPaymentIngestionRole(restricted, schema)).resolves.toBeUndefined();
    const input = {
      provider: 'stripe' as const,
      providerEventId: `evt_${randomUUID()}`,
      eventType: 'invoice.paid',
      payload: {},
    };
    await expect(guarded.recordEvent(input)).rejects.toMatchObject({ reason: 'unavailable' });
    expect(await count('payment_provider_events', 'provider_event_id', input.providerEventId)).toBe(
      0,
    );
    await pool.query(`GRANT UPDATE ON "${schema}".payment_provider_events TO payment_ingest_test`);
    try {
      await expect(assertPaymentIngestionRole(restricted, schema)).rejects.toMatchObject({
        reason: 'unsafe_role',
      });
    } finally {
      await pool.query(
        `REVOKE UPDATE ON "${schema}".payment_provider_events FROM payment_ingest_test`,
      );
    }
    await pool.query('ALTER ROLE payment_ingest_test BYPASSRLS');
    try {
      await expect(assertPaymentIngestionRole(restricted, schema)).rejects.toMatchObject({
        reason: 'unsafe_role',
      });
      await expect(guarded.recordEvent(input)).rejects.toMatchObject({ reason: 'unsafe_role' });
    } finally {
      await pool.query('ALTER ROLE payment_ingest_test NOBYPASSRLS');
    }
    await pool.query(`GRANT SELECT ON "${schema}".tenants TO payment_ingest_test`);
    try {
      await expect(assertPaymentIngestionRole(restricted, schema)).rejects.toMatchObject({
        reason: 'unsafe_role',
      });
    } finally {
      await pool.query(`REVOKE SELECT ON "${schema}".tenants FROM payment_ingest_test`);
    }
  });

  it('cannot persist an attributed row through the checked store either', async () => {
    // openPaymentEventStore runs DISCARD ALL and never sets app.tenant_id, so forced tenant
    // RLS refuses every statement, attributed or not. This pins the documented limitation.
    const tenantId = randomUUID();
    const billingAccountId = randomUUID();
    await pool.query(`INSERT INTO "${schema}".tenants(id,slug,name) VALUES($1,$2,'Attributed')`, [
      tenantId,
      `attr-${tenantId}`,
    ]);
    const admin = await pool.connect();
    try {
      // The deferred account constraint requires one authoritative channel at commit.
      await admin.query('BEGIN');
      await admin.query(`INSERT INTO "${schema}".billing_accounts(id,tenant_id) VALUES ($1,$2)`, [
        billingAccountId,
        tenantId,
      ]);
      await admin.query(
        `INSERT INTO "${schema}".billing_channels
         (tenant_id,billing_account_id,channel,authoritative,external_ref)
         VALUES ($1,$2,'disabled',true,$3)`,
        [tenantId, billingAccountId, `synthetic:authoritative:${billingAccountId}`],
      );
      await admin.query('COMMIT');
    } catch (error) {
      await admin.query('ROLLBACK');
      throw error;
    } finally {
      admin.release();
    }
    await expect(assertPaymentIngestionRole(restricted, schema)).resolves.toBeUndefined();
    const event = {
      provider: 'stripe' as const,
      providerEventId: `evt_${randomUUID().replaceAll('-', '')}`,
      eventType: 'invoice.paid',
      payload: { id: 'attributed' },
      tenantId,
      billingAccountId,
    };
    const reconciliationKey = `stripe:subscription:sub_attr:${randomUUID()}`;
    const reconciliation = {
      provider: 'stripe' as const,
      reconciliationKey,
      objectType: 'subscription' as const,
      objectId: 'sub_attr',
      outcome: 'matched' as const,
      details: { runId: 'attributed' },
      tenantId,
      billingAccountId,
    };
    const { billingAccountId: _eventAccount, ...tenantOnlyEvent } = event;
    for (const input of [event, tenantOnlyEvent])
      await expect(guarded.recordEvent(input)).rejects.toMatchObject({ reason: 'unavailable' });
    const { billingAccountId: _recordAccount, ...tenantOnlyRecord } = reconciliation;
    for (const input of [reconciliation, tenantOnlyRecord])
      await expect(guarded.recordReconciliation(input)).rejects.toMatchObject({
        reason: 'unavailable',
      });
    expect(await count('payment_provider_events', 'provider_event_id', event.providerEventId)).toBe(
      0,
    );
    expect(await count('reconciliation_records', 'reconciliation_key', reconciliationKey)).toBe(0);
    expect(await count('payment_provider_events', 'tenant_id', tenantId)).toBe(0);
    expect(await count('reconciliation_records', 'tenant_id', tenantId)).toBe(0);
    // The refusal is the forced tenant policy (42501), not a grant or validation failure.
    const client = await restricted.connect();
    try {
      await client.query('DISCARD ALL');
      await expect(
        client.query(
          `INSERT INTO "${schema}".payment_provider_events (tenant_id, billing_account_id, provider, provider_event_id, event_type, payload)
           VALUES ($1, $2, 'stripe', $3, 'invoice.paid', '{}')`,
          [tenantId, billingAccountId, event.providerEventId],
        ),
      ).rejects.toMatchObject({ code: '42501' });
    } finally {
      client.release();
    }
    expect(await count('payment_provider_events', 'tenant_id', tenantId)).toBe(0);
  });

  it('enforces the attribution check at the database boundary', async () => {
    await expect(
      pool.query(
        `INSERT INTO "${schema}".payment_provider_events (billing_account_id, provider, provider_event_id, event_type, payload)
         VALUES ($1, 'stripe', $2, 'invoice.paid', '{}')`,
        [randomUUID(), `evt_${randomUUID()}`],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('writes one reconciliation outcome per key across retries', async () => {
    const reconciliationKey = `stripe:subscription:sub_x:${randomUUID()}`;
    const input = {
      provider: 'stripe' as const,
      reconciliationKey,
      objectType: 'subscription' as const,
      objectId: 'sub_x',
      outcome: 'missing' as const,
      details: { runId: 'run' },
    };
    const first = await store.recordReconciliation(input);
    const again = await store.recordReconciliation(input);
    await expect(
      store.recordReconciliation({ ...input, outcome: 'matched' }),
    ).rejects.toMatchObject({ reason: 'conflict' });
    await expect(
      store.recordReconciliation({ ...input, details: { runId: 'changed' } }),
    ).rejects.toMatchObject({ reason: 'conflict' });
    expect([first.outcome, again.outcome]).toEqual(['recorded', 'duplicate']);
    expect(again.id).toBe(first.id);

    const tenantId = randomUUID();
    await pool.query(`INSERT INTO "${schema}".tenants (id, slug, name) VALUES ($1, $2, $3)`, [
      tenantId,
      `pay-${tenantId}`,
      'Payment test tenant',
    ]);
    await expect(store.recordReconciliation({ ...input, tenantId })).rejects.toMatchObject({
      reason: 'conflict',
    });
    expect(await count('reconciliation_records', 'reconciliation_key', reconciliationKey)).toBe(1);
  });
});
