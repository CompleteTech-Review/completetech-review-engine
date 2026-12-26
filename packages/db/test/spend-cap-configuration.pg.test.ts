import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import { runMigrations } from '../src/migrations.js';
import { configureSpendCaps } from '../src/spend-cap-configuration.js';
import type { TenantDatabase } from '../src/tenant-database.js';
import { startDisposablePostgres } from './support/disposable-postgres.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);

describe.runIf(enabled)('spend cap configuration on owned PostgreSQL', () => {
  it('preserves account lock order across reversed starts, equal clocks and clock regressions', async () => {
    const postgres = await startDisposablePostgres();
    let first: PoolClient | undefined;
    let second: PoolClient | undefined;
    try {
      const { schema, admin } = postgres;
      await runMigrations(postgres.worker, {
        directory: fileURLToPath(new URL('../migrations/', import.meta.url)),
        schema,
      });
      const tenantId = randomUUID();
      await admin.query(
        `INSERT INTO "${schema}".tenants (id, slug, name) VALUES ($1, $2, 'Caps')`,
        [tenantId, `caps-${tenantId}`],
      );
      const account = await admin.query<{ id: string }>(
        `INSERT INTO "${schema}".usage_ledger_accounts
          (tenant_id, review_unit_balance, monetary_balance_micros, safety_reserve_units, daily_cost_cap_micros)
         VALUES ($1, 1000, 1000000, 0, 5) RETURNING id`,
        [tenantId],
      );
      const accountId = account.rows[0]!.id;
      first = await admin.connect();
      second = await admin.connect();
      for (const client of [first, second]) {
        await client.query('BEGIN');
        await client.query(`SET LOCAL search_path TO "${schema}", public`);
        // Establish each transaction's start before continuing.
        await client.query('SELECT now()');
        if (client === first) await client.query('SELECT pg_sleep(0.02)');
      }
      const database = (client: PoolClient) =>
        ({
          transaction: async (_tenant: string, operation: (queries: unknown) => Promise<unknown>) =>
            operation(client),
          close: async () => {},
        }) as TenantDatabase;
      const authorize = async () => ({ tenantId, actor: { type: 'user' as const, id: 'admin' } });
      const change = (client: PoolClient, daily: number) =>
        configureSpendCaps(database(client), authorize, {
          tenantId,
          accountId,
          caps: { daily, monthly: null, run: null },
        });
      // The earlier transaction pauses before its lock; the later transaction commits first.
      await change(second, 10);
      await second.query('COMMIT');
      await change(first, 20);
      await first.query('COMMIT');
      const events = await admin.query<{
        old_daily: string;
        new_daily: string;
        same_time: boolean;
        resource_id: string;
        current_daily: string;
      }>(
        `SELECT e.details->>'old_daily' AS old_daily, e.details->>'new_daily' AS new_daily,
          e.resource_id, a.daily_cost_cap_micros::text AS current_daily,
          e.occurred_at = a.updated_at AS same_time
         FROM "${schema}".audit_events e
         JOIN "${schema}".usage_ledger_accounts a ON a.id = e.resource_id::uuid
         WHERE e.tenant_id = $1 AND e.action = 'configuration.spend_caps_updated'
         ORDER BY e.occurred_at DESC`,
        [tenantId],
      );
      expect(events.rows).toEqual([
        {
          old_daily: '10',
          new_daily: '20',
          same_time: true,
          resource_id: accountId,
          current_daily: '20',
        },
        {
          old_daily: '5',
          new_daily: '10',
          same_time: false,
          resource_id: accountId,
          current_daily: '20',
        },
      ]);

      // Shadow the wall clock only inside this disposable transaction. Use SQL
      // comparisons throughout so JavaScript Date cannot truncate microseconds.
      await first.query('BEGIN');
      await first.query(`SET LOCAL search_path TO "${schema}", pg_catalog`);
      await first.query(`CREATE FUNCTION "${schema}".clock_timestamp() RETURNS timestamptz
        LANGUAGE sql AS $$ SELECT now() + current_setting('test.clock_offset')::interval $$`);
      await first.query("SET LOCAL test.clock_offset = '1 day'");
      await change(first, 30);
      await change(first, 40); // Same reading.
      await first.query("SET LOCAL test.clock_offset = '-1 day'");
      await change(first, 50);
      // Model an intervening settlement writing its earlier transaction start.
      await first.query('UPDATE usage_ledger_accounts SET updated_at = now() WHERE id = $1', [
        accountId,
      ]);
      await change(first, 60);
      // Include the two committed events so day-scale offsets exercise the
      // full query regardless of when PostgreSQL evaluates the projection.
      const ordered = await first.query<{ daily: string; offset_us: string; same_time: boolean }>(
        `
        SELECT e.details->>'new_daily' AS daily,
          (extract(epoch FROM (e.occurred_at - (now() + interval '1 day'))) * 1000000)::bigint AS offset_us,
          e.occurred_at = a.updated_at AS same_time
        FROM audit_events e JOIN usage_ledger_accounts a ON a.id::text = e.resource_id
        WHERE a.id = $1 AND e.action = 'configuration.spend_caps_updated'
        ORDER BY e.occurred_at DESC, e.id DESC`,
        [accountId],
      );
      expect(ordered.rows.slice(0, 4)).toEqual([
        { daily: '60', offset_us: '3', same_time: true },
        { daily: '50', offset_us: '2', same_time: false },
        { daily: '40', offset_us: '1', same_time: false },
        { daily: '30', offset_us: '0', same_time: false },
      ]);
      const earlier = ordered.rows.slice(4);
      expect(earlier.map((event) => event.daily)).toEqual(['20', '10']);
      for (const event of earlier) {
        expect(BigInt(event.offset_us)).toBeLessThan(-2_147_483_648n);
      }
      await first.query('ROLLBACK');
    } finally {
      first?.release();
      second?.release();
      await postgres.close();
    }
  }, 60_000);
});
