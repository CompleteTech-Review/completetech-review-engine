import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { discoverMigrations } from '../src/migrations.js';
import { withMigrationFixture } from './support/migration-fixture.js';

const enabled = Boolean(process.env['CTR_FIXTURE_TESTS']);
const directory = fileURLToPath(new URL('../migrations/', import.meta.url));

describe.runIf(enabled)('billing ledger schema on PostgreSQL', () => {
  it('retains all four entities, enforces tenant-scoped identities and refuses history mutation', async () => {
    await withMigrationFixture(directory, async (f) => {
      const migrations = discoverMigrations(directory);
      const migrationIndex = migrations.findIndex((migration) => migration.version === '0052');
      expect(migrationIndex).toBeGreaterThanOrEqual(0);
      const suffix = migrations.length - migrationIndex;
      await f.up();
      const applied = await f.catalog();
      await f.down(suffix);
      const prior = await f.catalog();
      await f.up();
      expect(await f.catalog()).toEqual(applied);
      await f.down(suffix);
      expect(await f.catalog()).toEqual(prior);
      await f.up();
      const t = (name: string) => `"${f.schema}"."${name}"`;
      const tenant = randomUUID();
      const other = randomUUID();
      await f.admin.query(
        `INSERT INTO ${t('tenants')} (id, slug, name) VALUES ($1::uuid,$1::uuid::text,'A'),($2::uuid,$2::uuid::text,'B')`,
        [tenant, other],
      );
      const account = await f.admin.query<{ id: string; tenant_id: string }>(
        `INSERT INTO ${t('usage_ledger_accounts')} (tenant_id,review_unit_balance,monetary_balance_micros,safety_reserve_units)
         VALUES ($1,100,1000,0),($2,100,1000,0) RETURNING id,tenant_id`,
        [tenant, other],
      );
      const a = account.rows.find((row) => row.tenant_id === tenant)!.id;
      const b = account.rows.find((row) => row.tenant_id === other)!.id;
      const reservation = (
        await f.admin.query<{ id: string }>(
          `SELECT ${t('reserve_usage')}($1,$2,NULL,'reservation',5,100) AS id`,
          [tenant, a],
        )
      ).rows[0]!.id;
      const retry = (
        await f.admin.query<{ id: string }>(
          `SELECT ${t('reserve_usage')}($1,$2,NULL,'reservation',5,100) AS id`,
          [tenant, a],
        )
      ).rows[0]!.id;
      expect(retry).toBe(reservation);
      const usage = `INSERT INTO ${t('usage_events')} (tenant_id,reservation_id,kind,units,cost_micros,idempotency_key) VALUES ($1,$2,'model',1,10,'event')`;
      await f.admin.query(usage, [tenant, reservation]);
      await expect(f.admin.query(usage, [tenant, reservation])).rejects.toMatchObject({
        code: '23505',
      });
      const quote = `INSERT INTO ${t('review_unit_quotes')} (tenant_id,account_id,idempotency_key,quoted_units,quoted_cost_micros,formula_version) VALUES ($1,$2,$3,5,100,'v1')`;
      const entry = `INSERT INTO ${t('credit_ledger_entries')} (tenant_id,account_id,idempotency_key,units_delta,reason) VALUES ($1,$2,$3,2,'grant')`;
      for (const insert of [quote, entry]) {
        await f.admin.query(insert, [tenant, a, 'shared-key']);
        await expect(f.admin.query(insert, [tenant, a, 'shared-key'])).rejects.toMatchObject({
          code: '23505',
        });
        await f.admin.query(insert, [other, b, 'shared-key']);
        await expect(f.admin.query(insert, [tenant, a, null])).rejects.toMatchObject({
          code: '23502',
        });
        for (const invalidKey of [
          '',
          ' ',
          '\t\r\n',
          ' '.repeat(513),
          'a'.repeat(513),
          'é'.repeat(257),
        ]) {
          await expect(f.admin.query(insert, [tenant, a, invalidKey])).rejects.toMatchObject({
            code: '23514',
          });
        }
        await f.admin.query(insert, [tenant, a, 'é'.repeat(256)]);
        await expect(f.admin.query(insert, [tenant, b, 'cross-account'])).rejects.toMatchObject({
          code: '23503',
        });
      }
      await expect(
        f.admin.query(
          `INSERT INTO ${t('credit_ledger_entries')} (tenant_id,account_id,reservation_id,idempotency_key,units_delta,reason) VALUES ($1,$2,$3,'wrong-reservation',1,'test')`,
          [other, b, reservation],
        ),
      ).rejects.toMatchObject({ code: '23503' });
      for (const table of ['usage_events', 'review_unit_quotes', 'credit_ledger_entries']) {
        for (const statement of [
          `UPDATE ${t(table)} SET tenant_id=tenant_id`,
          `DELETE FROM ${t(table)}`,
          `TRUNCATE ${t(table)}`,
        ]) {
          await expect(f.admin.query(statement)).rejects.toThrow('append-only');
        }
      }
      await f.admin.query(
        `INSERT INTO ${t('usage_settlements')} (tenant_id,reservation_id,currency) VALUES ($1,$2,'USD')`,
        [tenant, reservation],
      );
      for (const statement of [
        `UPDATE ${t('usage_settlements')} SET currency=currency`,
        `DELETE FROM ${t('usage_settlements')}`,
        `TRUNCATE ${t('usage_settlements')}`,
      ]) {
        await expect(f.admin.query(statement)).rejects.toThrow('append-only');
      }
      const down = await readFile(
        new URL('../migrations/0052_billing_quote_credit_ledger.down.sql', import.meta.url),
        'utf8',
      );
      const owner = await f.worker.connect();
      try {
        await owner.query('BEGIN');
        await owner.query(`SET LOCAL search_path TO "${f.schema}", pg_catalog`);
        await expect(owner.query(down)).rejects.toMatchObject({
          code: '23514',
          message: 'cannot discard retained billing quotes or credit entries',
        });
        await owner.query('ROLLBACK');
      } finally {
        owner.release();
      }

      expect(await f.catalog()).toEqual(applied);
      // Non-bypass role sees only its tenant even when granted broad table privileges.
      const role = `ledger_test_${randomUUID().replaceAll('-', '')}`;
      await f.admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOBYPASSRLS`);
      try {
        await f.admin.query(`GRANT USAGE ON SCHEMA "${f.schema}" TO ${role}`);
        await f.admin.query(
          `GRANT SELECT,INSERT,UPDATE,DELETE ON ${t('review_unit_quotes')},${t('credit_ledger_entries')} TO ${role}`,
        );
        const client = await f.admin.connect();
        try {
          await client.query('BEGIN');
          await client.query(`SET LOCAL ROLE ${role}`);
          await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
          for (const table of ['review_unit_quotes', 'credit_ledger_entries']) {
            const rows = await client.query<{ tenant_id: string }>(
              `SELECT tenant_id FROM ${t(table)}`,
            );
            expect(rows.rows).toEqual([{ tenant_id: tenant }, { tenant_id: tenant }]);
          }
          await client.query('COMMIT');
          for (const insert of [quote, entry]) {
            await client.query('BEGIN');
            await client.query(`SET LOCAL ROLE ${role}`);
            await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
            await client.query(insert, [tenant, a, 'own-tenant']);
            await expect(client.query(insert, [other, b, 'forged-tenant'])).rejects.toMatchObject({
              code: '42501',
            });
            await client.query('ROLLBACK');
            await client.query('BEGIN');
            await client.query(`SET LOCAL ROLE ${role}`);
            await expect(client.query(insert, [tenant, a, 'no-context'])).rejects.toMatchObject({
              code: '42501',
            });
            await client.query('ROLLBACK');
          }
        } finally {
          client.release();
        }
      } finally {
        await f.admin.query(`DROP OWNED BY ${role}`);
        await f.admin.query(`DROP ROLE ${role}`);
      }
    });
  }, 120_000);
});
