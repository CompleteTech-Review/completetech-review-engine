import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { configureSpendCaps } from '../src/spend-cap-configuration.js';
import { runMigrations } from '../src/migrations.js';
import { openTenantDatabase } from '../src/tenant-database.js';
import { startDisposablePostgres, type DisposablePostgres } from './support/disposable-postgres.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);

describe.skipIf(!enabled)('spend cap audit rollback on owned PostgreSQL', () => {
  let postgres: DisposablePostgres;
  let database: ReturnType<typeof openTenantDatabase>;

  beforeAll(async () => {
    postgres = await startDisposablePostgres();
    const { schema, admin, worker } = postgres;
    await runMigrations(worker, {
      directory: fileURLToPath(new URL('../migrations/', import.meta.url)),
      schema,
    });

    const role = `cap_audit_${randomUUID().replaceAll('-', '')}`;
    const password = randomUUID();
    await admin.query(`CREATE ROLE "${role}" LOGIN PASSWORD '${password}'`);
    await admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO "${role}"`);
    await admin.query(`GRANT SELECT, UPDATE ON "${schema}".usage_ledger_accounts TO "${role}"`);
    await admin.query(`GRANT SELECT, INSERT ON "${schema}".audit_events TO "${role}"`);

    const url = new URL('postgresql://localhost/postgres');
    url.username = role;
    url.password = password;
    url.searchParams.set('host', String(worker.options.host));
    url.searchParams.set('port', String(worker.options.port));
    database = openTenantDatabase({
      connectionString: url.toString(),
      schema,
      maxConnections: 1,
      transactionTimeoutMs: 10_000,
    });
  }, 60_000);

  afterAll(async () => {
    await database?.close();
    await postgres?.close();
  });

  it('rolls back all cap fields and updated_at when only the audit insert fails, then retries', async () => {
    const { schema, admin } = postgres;
    const tenantId = randomUUID();
    const tenantTable = (name: string) => `"${schema}"."${name}"`;
    await admin.query(
      `INSERT INTO ${tenantTable('tenants')} (id, slug, name) VALUES ($1, $2, 'Cap rollback')`,
      [tenantId, tenantId],
    );
    const inserted = await admin.query<{ id: string }>(
      `INSERT INTO ${tenantTable('usage_ledger_accounts')}
         (tenant_id, review_unit_balance, monetary_balance_micros, safety_reserve_units,
          daily_cost_cap_micros, monthly_cost_cap_micros, run_max_cost_micros)
       VALUES ($1, 1000, 1000000, 0, 110, 220, 33) RETURNING id`,
      [tenantId],
    );
    const accountId = inserted.rows[0]!.id;
    const actorId = 'cap-rollback-admin';
    const authorize = async () => ({ tenantId, actor: { type: 'user' as const, id: actorId } });
    const request = {
      tenantId,
      accountId,
      caps: { daily: 440, monthly: 550, run: 66 },
    };

    const initial = await admin.query<{
      daily: string | null;
      monthly: string | null;
      run: string | null;
      updated_at: string;
    }>(
      `SELECT daily_cost_cap_micros::text AS daily,
         monthly_cost_cap_micros::text AS monthly,
         run_max_cost_micros::text AS run, updated_at::text
       FROM ${tenantTable('usage_ledger_accounts')} WHERE tenant_id = $1 AND id = $2`,
      [tenantId, accountId],
    );

    await admin.query(`
      CREATE FUNCTION ${tenantTable('reject_cap_audit_insert')}() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action = 'configuration.spend_caps_updated'
           AND NEW.actor_id = '${actorId}' THEN
          RAISE EXCEPTION 'fixture cap audit insert failure';
        END IF;
        RETURN NEW;
      END;
      $$`);
    await admin.query(`
      CREATE TRIGGER reject_cap_audit_insert
      BEFORE INSERT ON ${tenantTable('audit_events')}
      FOR EACH ROW EXECUTE FUNCTION ${tenantTable('reject_cap_audit_insert')}()`);

    await expect(configureSpendCaps(database, authorize, request)).rejects.toMatchObject({
      name: 'TenantDatabaseError',
      reason: 'unavailable',
    });

    const afterFailure = await admin.query<{
      daily: string | null;
      monthly: string | null;
      run: string | null;
      updated_at: string;
    }>(
      `SELECT daily_cost_cap_micros::text AS daily,
         monthly_cost_cap_micros::text AS monthly,
         run_max_cost_micros::text AS run, updated_at::text
       FROM ${tenantTable('usage_ledger_accounts')} WHERE tenant_id = $1 AND id = $2`,
      [tenantId, accountId],
    );
    expect(afterFailure.rows).toEqual(initial.rows);
    const absent = await admin.query(
      `SELECT id FROM ${tenantTable('audit_events')}
       WHERE tenant_id = $1 AND action = 'configuration.spend_caps_updated'
         AND resource_id = $2`,
      [tenantId, accountId],
    );
    expect(absent.rows).toEqual([]);

    await admin.query(`DROP TRIGGER reject_cap_audit_insert ON ${tenantTable('audit_events')}`);
    await admin.query(`DROP FUNCTION ${tenantTable('reject_cap_audit_insert')}()`);
    await configureSpendCaps(database, authorize, request);

    const committed = await admin.query<{
      daily: string | null;
      monthly: string | null;
      run: string | null;
      updated_at: string;
    }>(
      `SELECT daily_cost_cap_micros::text AS daily,
         monthly_cost_cap_micros::text AS monthly,
         run_max_cost_micros::text AS run, updated_at::text
       FROM ${tenantTable('usage_ledger_accounts')} WHERE tenant_id = $1 AND id = $2`,
      [tenantId, accountId],
    );
    expect(committed.rows[0]).toMatchObject({ daily: '440', monthly: '550', run: '66' });
    const events = await admin.query<{
      actor_type: string;
      actor_id: string;
      details: {
        old_daily: string;
        old_monthly: string;
        old_run: string;
        new_daily: string;
        new_monthly: string;
        new_run: string;
      };
      count: string;
      same_time: boolean;
    }>(
      `SELECT e.actor_type, e.actor_id, e.details,
         count(*) OVER ()::text AS count, e.occurred_at = a.updated_at AS same_time
       FROM ${tenantTable('audit_events')} e
       JOIN ${tenantTable('usage_ledger_accounts')} a ON a.id::text = e.resource_id
       WHERE e.tenant_id = $1 AND e.action = 'configuration.spend_caps_updated'
         AND e.resource_id = $2`,
      [tenantId, accountId],
    );
    expect(events.rows).toEqual([
      {
        actor_type: 'user',
        actor_id: actorId,
        details: {
          old_daily: '110',
          old_monthly: '220',
          old_run: '33',
          new_daily: '440',
          new_monthly: '550',
          new_run: '66',
        },
        count: '1',
        same_time: true,
      },
    ]);
  }, 60_000);
});
