import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Pool, PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/migrations.js';
import { startDisposablePostgres, type DisposablePostgres } from './support/disposable-postgres.js';

// These tests only use an owned ephemeral cluster. DATABASE_URL is never a target.
// Admin inserts below are synthetic retained-data setup, not service ingestion.
// Retention does not prove processing, scheduling, or once-only processor charges (#846/#703).
const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const migrations = fileURLToPath(new URL('../migrations/', import.meta.url));
const initialInverse = new URL(
  '../migrations/0070_payment_event_initial_state.down.sql',
  import.meta.url,
);
const inverse = new URL('../migrations/0048_payment_event_retention.down.sql', import.meta.url);
const tables = ['payment_provider_events', 'reconciliation_records'] as const;
type Queryable = Pick<Pool, 'query'>;

async function insertEvent(
  pool: Queryable,
  schema: string,
  tenantId: string | null = null,
  accountId: string | null = null,
) {
  const id = randomUUID();
  const key = `synthetic:${randomUUID()}`;
  await pool.query(
    `INSERT INTO "${schema}".payment_provider_events
     (id, tenant_id, billing_account_id, provider, provider_event_id, event_type, payload, received_at)
     VALUES ($1,$2,$4,'stripe',$3,'invoice.paid','{"synthetic":true}','2026-11-01T00:00:00Z')`,
    [id, tenantId, key, accountId],
  );
  return { id, key };
}

async function insertReconciliation(
  pool: Queryable,
  schema: string,
  tenantId: string | null = null,
  accountId: string | null = null,
) {
  const id = randomUUID();
  const key = `synthetic:${randomUUID()}`;
  await pool.query(
    `INSERT INTO "${schema}".reconciliation_records
     (id, tenant_id, billing_account_id, provider, reconciliation_key, object_type, object_id, outcome, details)
     VALUES ($1,$2,$4,'stripe',$3,'invoice','synthetic-invoice','matched','{"synthetic":true}')`,
    [id, tenantId, key, accountId],
  );
  return { id, key };
}

async function seedTenant(pool: Pool, schema: string) {
  const id = randomUUID();
  await pool.query(`INSERT INTO "${schema}".tenants (id,slug,name) VALUES ($1,$2,'Synthetic')`, [
    id,
    `synthetic-${id}`,
  ]);
  return id;
}

async function inTenant<T>(
  pool: Pool,
  schema: string,
  tenantId: string,
  use: (client: PoolClient) => Promise<T>,
) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL search_path TO "${schema}", pg_catalog`);
    await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
    return await use(client);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

async function expectGuard(operation: Promise<unknown>, message: string) {
  await expect(operation).rejects.toMatchObject({ code: '23514', message });
}

async function flags(pool: Pool, schema: string) {
  return (
    await pool.query(
      `SELECT c.relname,c.relrowsecurity,c.relforcerowsecurity
       FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname=$1 AND c.relname=ANY($2::text[]) ORDER BY c.relname`,
      [schema, tables],
    )
  ).rows;
}

describe.skipIf(!enabled)('payment retention contracts on owned PostgreSQL', () => {
  let fixture: DisposablePostgres;
  let admin: Pool;
  let schema: string;
  let tenantA: string;
  let tenantB: string;

  beforeAll(async () => {
    fixture = await startDisposablePostgres();
    admin = fixture.admin;
    schema = fixture.schema;
    await runMigrations(fixture.worker, { directory: migrations, schema });
    tenantA = await seedTenant(admin, schema);
    tenantB = await seedTenant(admin, schema);
  }, 30_000);

  afterAll(async () => {
    await fixture?.close();
  });

  it.each([
    ['processing', 0],
    ['processed', 0],
    ['ignored', 0],
    ['failed', 0],
    ['received', 1],
  ] as const)(
    'refuses initial status %s and attempts %i without reserving the event key',
    async (status, attempts) => {
      const key = `synthetic:${randomUUID()}`;
      const insert = (state: string, count: number) =>
        admin.query(
          `INSERT INTO "${schema}".payment_provider_events
       (provider, provider_event_id, event_type, payload, status, attempts)
       VALUES ('stripe',$1,'invoice.paid','{}',$2,$3)`,
          [key, state, count],
        );
      await expectGuard(insert(status, attempts), 'invalid initial payment event state');
      expect((await insert('received', 0)).rowCount).toBe(1);
    },
  );

  it('timestamps receipt at the database independently of a supplied date', async () => {
    const key = `synthetic:${randomUUID()}`;
    const result = await admin.query(
      `INSERT INTO "${schema}".payment_provider_events
       (provider, provider_event_id, event_type, payload, received_at)
       VALUES ('stripe',$1,'invoice.paid','{}','2000-01-01T00:00:00Z')
       RETURNING status, attempts, received_at = statement_timestamp() AS pinned`,
      [key],
    );
    expect(result.rows).toEqual([{ status: 'received', attempts: 0, pinned: true }]);
  });

  it('rejects every reconciliation update, delete and truncate with fixed diagnostics', async () => {
    const row = await insertReconciliation(admin, schema);
    for (const change of [
      "outcome='repaired'",
      "details='{}'::jsonb",
      "reconciliation_key=reconciliation_key || ':changed'",
      'id=id',
    ])
      await expectGuard(
        admin.query(`UPDATE "${schema}".reconciliation_records SET ${change} WHERE id=$1`, [
          row.id,
        ]),
        'reconciliation records are immutable',
      );
    await expectGuard(
      admin.query(`DELETE FROM "${schema}".reconciliation_records WHERE id=$1`, [row.id]),
      'reconciliation records are immutable',
    );
    await expectGuard(
      admin.query(`TRUNCATE "${schema}".reconciliation_records`),
      'reconciliation records are immutable',
    );
    expect(
      (await admin.query(`SELECT id FROM "${schema}".reconciliation_records WHERE id=$1`, [row.id]))
        .rowCount,
    ).toBe(1);
  });

  async function seedAccount(tenantId: string) {
    const accountId = randomUUID();
    const client = await admin.connect();
    try {
      // The deferred account constraint requires one open authoritative channel at commit.
      await client.query('BEGIN');
      await client.query(`INSERT INTO "${schema}".billing_accounts(id,tenant_id) VALUES ($1,$2)`, [
        accountId,
        tenantId,
      ]);
      await client.query(
        `INSERT INTO "${schema}".billing_channels
         (tenant_id,billing_account_id,channel,authoritative,external_ref)
         VALUES ($1,$2,'disabled',true,$3)`,
        [tenantId, accountId, `synthetic:authoritative:${accountId}`],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return accountId;
  }

  it('freezes every event identity field, including attribution and the replay key', async () => {
    const row = await insertEvent(admin, schema);
    const accountId = await seedAccount(tenantA);
    const attributed = await insertEvent(admin, schema, tenantA);
    const mutations: Array<[string, unknown, string]> = [
      ['id', randomUUID(), row.id],
      ['tenant_id', tenantA, row.id],
      ['billing_account_id', accountId, attributed.id],
      ['provider', 'invoice', row.id],
      ['provider_event_id', `changed:${randomUUID()}`, row.id],
      ['event_type', 'charge.refunded', row.id],
      ['payload', { synthetic: 'changed' }, row.id],
      ['received_at', '2026-11-02T00:00:00Z', row.id],
    ];
    for (const [column, value, id] of mutations)
      await expectGuard(
        admin.query(`UPDATE "${schema}".payment_provider_events SET ${column}=$1 WHERE id=$2`, [
          value,
          id,
        ]),
        'payment event identity is immutable',
      );
    await expectGuard(
      admin.query(`DELETE FROM "${schema}".payment_provider_events WHERE id=$1`, [row.id]),
      'payment events are retained',
    );
    await expectGuard(
      admin.query(`TRUNCATE "${schema}".payment_provider_events`),
      'payment events are retained',
    );
  });

  it.each(['processing', 'ignored', 'failed'])('allows received to %s', async (status) => {
    const { id } = await insertEvent(admin, schema);
    const result = await admin.query(
      `UPDATE "${schema}".payment_provider_events SET status=$1,attempts=attempts+1 WHERE id=$2 RETURNING status,attempts`,
      [status, id],
    );
    expect(result.rows).toEqual([{ status, attempts: 1 }]);
  });

  it.each(['processed', 'ignored', 'failed'])('allows processing to %s', async (status) => {
    const { id } = await insertEvent(admin, schema);
    await admin.query(
      `UPDATE "${schema}".payment_provider_events SET status='processing' WHERE id=$1`,
      [id],
    );
    const result = await admin.query(
      `UPDATE "${schema}".payment_provider_events SET status=$1,processed_at='2026-11-02T00:00:00Z' WHERE id=$2 RETURNING status`,
      [status, id],
    );
    expect(result.rows).toEqual([{ status }]);
  });

  it('rejects received to processed and processing to received', async () => {
    const { id } = await insertEvent(admin, schema);
    await expectGuard(
      admin.query(`UPDATE "${schema}".payment_provider_events SET status='processed' WHERE id=$1`, [
        id,
      ]),
      'invalid payment event transition',
    );
    await admin.query(
      `UPDATE "${schema}".payment_provider_events SET status='processing' WHERE id=$1`,
      [id],
    );
    await expectGuard(
      admin.query(`UPDATE "${schema}".payment_provider_events SET status='received' WHERE id=$1`, [
        id,
      ]),
      'invalid payment event transition',
    );
  });

  it.each(['received', 'processing'])(
    'allows operational changes at unchanged %s status but prevents decreasing attempts',
    async (status) => {
      const { id } = await insertEvent(admin, schema);
      if (status === 'processing')
        await admin.query(
          `UPDATE "${schema}".payment_provider_events SET status='processing' WHERE id=$1`,
          [id],
        );
      await admin.query(
        `UPDATE "${schema}".payment_provider_events SET attempts=3,last_error='synthetic retry',processed_at='2026-11-02T00:00:00Z' WHERE id=$1`,
        [id],
      );
      await admin.query(
        `UPDATE "${schema}".payment_provider_events SET last_error=NULL WHERE id=$1`,
        [id],
      );
      await expectGuard(
        admin.query(`UPDATE "${schema}".payment_provider_events SET attempts=2 WHERE id=$1`, [id]),
        'payment event attempts cannot decrease',
      );
      const row = (
        await admin.query(
          `SELECT status,attempts,last_error FROM "${schema}".payment_provider_events WHERE id=$1`,
          [id],
        )
      ).rows[0];
      expect(row).toEqual({ status, attempts: 3, last_error: null });
    },
  );

  it.each(['processed', 'ignored', 'failed'])(
    'freezes terminal %s rows including operational metadata',
    async (status) => {
      const { id } = await insertEvent(admin, schema);
      await admin.query(
        `UPDATE "${schema}".payment_provider_events SET status='processing' WHERE id=$1`,
        [id],
      );
      await admin.query(`UPDATE "${schema}".payment_provider_events SET status=$1 WHERE id=$2`, [
        status,
        id,
      ]);
      for (const change of [
        'attempts=attempts+1',
        "last_error='synthetic changed metadata'",
        "processed_at='2026-11-02T00:00:00Z'",
        "status='received'",
        "status='processing'",
        ...['processed', 'ignored', 'failed']
          .filter((next) => next !== status)
          .map((next) => `status='${next}'`),
      ])
        await expectGuard(
          admin.query(`UPDATE "${schema}".payment_provider_events SET ${change} WHERE id=$1`, [id]),
          'terminal payment events are immutable',
        );
    },
  );

  it('serializes concurrent changes without allowing attempts to move backwards', async () => {
    const { id } = await insertEvent(admin, schema);
    const first = await admin.connect();
    const second = await admin.connect();
    try {
      await first.query('BEGIN');
      await first.query(
        `UPDATE "${schema}".payment_provider_events SET status='processing',attempts=2 WHERE id=$1`,
        [id],
      );
      const rejected = expectGuard(
        second.query(`UPDATE "${schema}".payment_provider_events SET attempts=1 WHERE id=$1`, [id]),
        'payment event attempts cannot decrease',
      );
      await first.query('COMMIT');
      await rejected;
      expect(
        (
          await admin.query(
            `SELECT attempts FROM "${schema}".payment_provider_events WHERE id=$1`,
            [id],
          )
        ).rows,
      ).toEqual([{ attempts: 2 }]);
    } finally {
      await first.query('ROLLBACK');
      first.release();
      second.release();
    }
  });

  it('keeps deduplication keys occupied through terminal state and concurrent replays', async () => {
    const event = await insertEvent(admin, schema);
    const reconciliation = await insertReconciliation(admin, schema);
    await admin.query(
      `UPDATE "${schema}".payment_provider_events SET status='processing' WHERE id=$1`,
      [event.id],
    );
    await admin.query(
      `UPDATE "${schema}".payment_provider_events SET status='processed' WHERE id=$1`,
      [event.id],
    );
    await expectGuard(
      admin.query(`DELETE FROM "${schema}".payment_provider_events WHERE id=$1`, [event.id]),
      'payment events are retained',
    );
    await expectGuard(
      admin.query(`DELETE FROM "${schema}".reconciliation_records WHERE id=$1`, [
        reconciliation.id,
      ]),
      'reconciliation records are immutable',
    );
    const replays = await Promise.all(
      Array.from({ length: 6 }, async () => {
        const eventResult = await admin.query(
          `INSERT INTO "${schema}".payment_provider_events(provider,provider_event_id,event_type,payload)
         VALUES ('stripe',$1,'invoice.paid','{"synthetic":true}') ON CONFLICT(provider,provider_event_id) DO NOTHING RETURNING id`,
          [event.key],
        );
        const reconciliationResult = await admin.query(
          `INSERT INTO "${schema}".reconciliation_records(provider,reconciliation_key,object_type,object_id,outcome)
         VALUES ('stripe',$1,'invoice','synthetic-invoice','matched') ON CONFLICT(provider,reconciliation_key) DO NOTHING RETURNING id`,
          [reconciliation.key],
        );
        return [eventResult.rowCount, reconciliationResult.rowCount];
      }),
    );
    expect(replays).toEqual(Array.from({ length: 6 }, () => [0, 0]));
    expect(
      (
        await admin.query(
          `SELECT id,status,attempts FROM "${schema}".payment_provider_events WHERE provider='stripe' AND provider_event_id=$1`,
          [event.key],
        )
      ).rows,
    ).toEqual([{ id: event.id, status: 'processed', attempts: 0 }]);
    expect(
      (
        await admin.query(
          `SELECT id FROM "${schema}".reconciliation_records WHERE provider='stripe' AND reconciliation_key=$1`,
          [reconciliation.key],
        )
      ).rows,
    ).toEqual([{ id: reconciliation.id }]);
  });

  it('preserves forced tenant RLS and NULL-tenant quarantine on both stores', async () => {
    for (const table of tables) {
      const insert = table === 'payment_provider_events' ? insertEvent : insertReconciliation;
      const own = await insert(admin, schema, tenantA);
      const foreign = await insert(admin, schema, tenantB);
      const quarantined = await insert(admin, schema);
      await inTenant(fixture.worker, schema, tenantA, async (client) => {
        expect(
          (
            await client.query(`SELECT id FROM ${table} WHERE id=ANY($1::uuid[])`, [
              [own.id, foreign.id, quarantined.id],
            ])
          ).rows,
        ).toEqual([{ id: own.id }]);
        expect(
          (
            await client.query(`DELETE FROM ${table} WHERE id=ANY($1::uuid[])`, [
              [foreign.id, quarantined.id],
            ])
          ).rowCount,
        ).toBe(0);
      });
      await expect(
        inTenant(fixture.worker, schema, tenantA, async (client) => insert(client, schema)),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        inTenant(fixture.worker, schema, tenantA, async (client) =>
          insert(client, schema, tenantB),
        ),
      ).rejects.toMatchObject({ code: '42501' });
    }
    expect(await flags(admin, schema)).toEqual(
      tables.map((relname) => ({ relname, relrowsecurity: true, relforcerowsecurity: true })),
    );
    const policies = await admin.query(
      `SELECT c.relname,p.polname,p.polpermissive,p.polcmd,p.polroles
       FROM pg_catalog.pg_policy p JOIN pg_catalog.pg_class c ON c.oid=p.polrelid
       JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname=$1 AND c.relname=ANY($2::text[]) ORDER BY c.relname,p.polname`,
      [schema, tables],
    );
    expect(policies.rows).toEqual(
      tables.flatMap((relname) => [
        { relname, polname: 'ctr_tenant_access', polpermissive: true, polcmd: '*', polroles: [0] },
        { relname, polname: 'ctr_tenant_guard', polpermissive: false, polcmd: '*', polroles: [0] },
      ]),
    );
  });

  it('indexes stuck events by status, received_at and id with only nonterminal statuses', async () => {
    const indexes = await admin.query<{ columns: string[]; predicate: string }>(
      `SELECT ARRAY(SELECT a.attname::text FROM unnest(i.indkey::smallint[]) WITH ORDINALITY k(attnum,position)
         JOIN pg_catalog.pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.attnum
         WHERE k.position<=i.indnkeyatts ORDER BY k.position) AS columns,
         pg_catalog.pg_get_expr(i.indpred,i.indrelid) AS predicate
       FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid=i.indrelid
       JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname=$1 AND c.relname='payment_provider_events' AND i.indpred IS NOT NULL
         AND i.indisvalid AND i.indisready`,
      [schema],
    );
    const index = indexes.rows.find((row) => row.columns.join(',') === 'status,received_at,id');
    expect(index).toBeDefined();
    if (!index) throw new Error('missing stuck payment events index');
    const statuses = ['received', 'processing', 'processed', 'ignored', 'failed'];
    const membership = await admin.query(
      `SELECT status,(${index.predicate}) AS included FROM unnest($1::text[]) AS candidate(status)`,
      [statuses],
    );
    expect(membership.rows).toEqual(
      statuses.map((status) => ({
        status,
        included: status === 'received' || status === 'processing',
      })),
    );
  });

  it.each(
    tables.flatMap((table) => ['tenants', 'billing_accounts'].map((parent) => ({ table, parent }))),
  )('refuses deleting $parent when its cascade reaches $table', async ({ table, parent }) => {
    const tenantId = await seedTenant(admin, schema);
    const accountId = parent === 'billing_accounts' ? await seedAccount(tenantId) : null;
    const insert = table === 'payment_provider_events' ? insertEvent : insertReconciliation;
    const child = await insert(admin, schema, tenantId, accountId);
    const parentId = accountId ?? tenantId;
    await expectGuard(
      admin.query(`DELETE FROM "${schema}".${parent} WHERE id=$1`, [parentId]),
      table === 'payment_provider_events'
        ? 'payment events are retained'
        : 'reconciliation records are immutable',
    );
    expect(
      (await admin.query(`SELECT id FROM "${schema}".${parent} WHERE id=$1`, [parentId])).rows,
    ).toEqual([{ id: parentId }]);
    expect(
      (await admin.query(`SELECT id FROM "${schema}".${table} WHERE id=$1`, [child.id])).rows,
    ).toEqual([{ id: child.id }]);
  });
});

describe.skipIf(!enabled)('payment retention inverse on owned PostgreSQL', () => {
  it.each(
    tables.flatMap((table) => [
      { table, attribution: 'another tenant' },
      { table, attribution: 'NULL tenant' },
    ]),
  )(
    'refuses $table containing $attribution as a real restricted table owner',
    async ({ table, attribution }) => {
      const fixture = await startDisposablePostgres();
      const { schema, admin, worker } = fixture;
      try {
        await runMigrations(worker, { directory: migrations, schema });
        const tenant = await seedTenant(admin, schema);
        const otherTenant = await seedTenant(admin, schema);
        const insert = table === 'payment_provider_events' ? insertEvent : insertReconciliation;
        const { id } = await insert(
          admin,
          schema,
          attribution === 'NULL tenant' ? null : otherTenant,
        );
        const sql = await readFile(inverse, 'utf8');
        const before = await flags(admin, schema);
        await expectGuard(
          inTenant(worker, schema, tenant, async (client) => {
            const identity = await client.query(
              `SELECT r.rolsuper,r.rolbypassrls,c.relowner=r.oid AS owns_table
           FROM pg_catalog.pg_roles r CROSS JOIN pg_catalog.pg_class c
           JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
           WHERE r.rolname=current_user AND n.nspname=$1 AND c.relname=$2`,
              [schema, table],
            );
            expect(identity.rows).toEqual([
              { rolsuper: false, rolbypassrls: false, owns_table: true },
            ]);
            expect((await client.query(`SELECT id FROM ${table} WHERE id=$1`, [id])).rowCount).toBe(
              0,
            );
            return client.query({ name: 'retention-refusal', text: sql });
          }),
          'cannot remove payment retention guards while records remain',
        );
        expect(await flags(admin, schema)).toEqual(before);
        expect(before.every((row) => row.relrowsecurity && row.relforcerowsecurity)).toBe(true);
        expect(
          (await admin.query(`SELECT id FROM "${schema}".${table} WHERE id=$1`, [id])).rowCount,
        ).toBe(1);
        await expectGuard(
          admin.query(`DELETE FROM "${schema}".${table} WHERE id=$1`, [id]),
          table === 'payment_provider_events'
            ? 'payment events are retained'
            : 'reconciliation records are immutable',
        );
      } finally {
        await fixture.close();
      }
    },
    30_000,
  );

  it('reverses empty tables and reapplies the migration with FORCE and guards intact', async () => {
    const fixture = await startDisposablePostgres();
    const { schema, admin, worker } = fixture;
    try {
      await runMigrations(worker, { directory: migrations, schema });
      const before = await flags(admin, schema);
      const client = await worker.connect();
      try {
        // Named statements enforce one command per inverse. No outer BEGIN hides
        // an incomplete rollback or a gap in the all-tenant retention check.
        await client.query(`SET search_path TO "${schema}", pg_catalog`);
        await client.query({
          name: 'remove-initial-state',
          text: await readFile(initialInverse, 'utf8'),
        });
        await client.query({ name: 'remove-retention', text: await readFile(inverse, 'utf8') });
        const removed = await client.query(
          "DELETE FROM schema_migrations WHERE version IN ('0048', '0070')",
        );
        expect(removed.rowCount).toBe(2);
      } finally {
        client.release(true);
      }
      expect(await flags(admin, schema)).toEqual(before);
      expect((await runMigrations(worker, { directory: migrations, schema })).applied).toEqual([
        '0048',
        '0070',
      ]);
      expect(await flags(admin, schema)).toEqual(before);
      await expectGuard(
        admin.query(
          `INSERT INTO "${schema}".payment_provider_events
          (provider, provider_event_id, event_type, payload, status)
          VALUES ('stripe',$1,'invoice.paid','{}','processed')`,
          [randomUUID()],
        ),
        'invalid initial payment event state',
      );
      const event = await insertEvent(admin, schema);
      const reconciliation = await insertReconciliation(admin, schema);
      await expectGuard(
        admin.query(`DELETE FROM "${schema}".payment_provider_events WHERE id=$1`, [event.id]),
        'payment events are retained',
      );
      await expectGuard(
        admin.query(
          `UPDATE "${schema}".reconciliation_records SET outcome='repaired' WHERE id=$1`,
          [reconciliation.id],
        ),
        'reconciliation records are immutable',
      );
    } finally {
      await fixture.close();
    }
  }, 30_000);
});
