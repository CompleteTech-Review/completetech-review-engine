import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/migrations.js';
import { startDisposablePostgres, type DisposablePostgres } from './support/disposable-postgres.js';
import { insertStep, matrixSteps, quote } from './support/tenant-table-matrix-fixtures.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const role = 'developer_review_grants_test';

describe.skipIf(!enabled)('developer review authority migration', () => {
  let fixture: DisposablePostgres;
  beforeAll(async () => {
    fixture = await startDisposablePostgres();
    await runMigrations(fixture.worker, {
      directory: fileURLToPath(new URL('../migrations/', import.meta.url)),
      schema: fixture.schema,
    });
    await fixture.admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOBYPASSRLS`);
    await fixture.admin.query(`GRANT USAGE ON SCHEMA ${quote(fixture.schema)} TO ${role}`);
    await fixture.admin.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ${quote(fixture.schema)}.developer_review_credentials TO ${role}`,
    );
  }, 30_000);
  afterAll(async () => {
    await fixture?.close();
  });

  async function transaction(fn: (client: PoolClient) => Promise<void>) {
    const client = await fixture.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL search_path=${quote(fixture.schema)},public,pg_catalog`);
      await fn(client);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }
  async function attempt(client: PoolClient, query: string, values: unknown[] = []) {
    await client.query('SAVEPOINT attempt');
    try {
      const result = await client.query(query, values);
      return { count: result.rowCount, code: undefined };
    } catch (error) {
      return { count: null, code: (error as { code?: string }).code };
    } finally {
      await client.query('ROLLBACK TO SAVEPOINT attempt');
      await client.query('RELEASE SAVEPOINT attempt');
    }
  }
  async function seed(client: PoolClient, tenant: string, ordinal: number) {
    const steps = matrixSteps(tenant, ordinal);
    const end = steps.findIndex((step) => step.table === 'entitlements');
    for (const step of steps.slice(0, end + 1)) await client.query(insertStep(step));
    return steps[end]!.row['id'];
  }
  // A statement has one start time. Separate clock reads can differ by a
  // microsecond, turning the zero-width rejection case into a valid interval.
  const insertWithDuration = (days: number) => `INSERT INTO developer_review_credentials
    (tenant_id,role_oid,role_name,entitlement_id,valid_from,valid_to)
    VALUES ($1,$2,$3,$4,statement_timestamp(),statement_timestamp() + ${days} * interval '1 day')`;
  const insert = insertWithDuration(1);

  it('restricts authority writes even with table privileges, while RLS isolates reads', async () => {
    await transaction(async (client) => {
      const tenants = [randomUUID(), randomUUID()];
      const entitlements = [await seed(client, tenants[0]!, 1), await seed(client, tenants[1]!, 2)];
      const oid = (await client.query('SELECT oid FROM pg_roles WHERE rolname=$1', [role])).rows[0]
        .oid;
      const args = tenants.map((tenant, i) => [tenant, oid, role, entitlements[i]]);
      expect(
        (
          await client.query(
            "SELECT has_table_privilege('public', 'developer_review_credentials', 'SELECT') AS allowed",
          )
        ).rows[0].allowed,
      ).toBe(false);
      for (const values of args) await client.query(insert, values);
      await client.query(`SET LOCAL ROLE ${role}`);
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenants[0]]);
      expect(
        (await client.query('SELECT tenant_id FROM developer_review_credentials')).rows,
      ).toEqual([{ tenant_id: tenants[0] }]);
      expect(await attempt(client, insert, [tenants[0], oid + 1, role, entitlements[0]])).toEqual({
        count: null,
        code: '42501',
      });
      expect(
        await attempt(
          client,
          'UPDATE developer_review_credentials SET enabled=false WHERE tenant_id=$1',
          [tenants[0]],
        ),
      ).toEqual({ count: null, code: '42501' });
      expect(
        await attempt(client, 'DELETE FROM developer_review_credentials WHERE tenant_id=$1', [
          tenants[0],
        ]),
      ).toEqual({ count: null, code: '42501' });
      expect(
        await attempt(
          client,
          'UPDATE developer_review_credentials SET enabled=false WHERE tenant_id=$1',
          [tenants[1]],
        ),
      ).toEqual({ count: 0, code: undefined });
      expect(
        await attempt(client, 'DELETE FROM developer_review_credentials WHERE tenant_id=$1', [
          tenants[1],
        ]),
      ).toEqual({ count: 0, code: undefined });
      await client.query("SELECT set_config('app.tenant_id','',true)");
      expect(await attempt(client, 'SELECT * FROM developer_review_credentials')).toEqual({
        count: null,
        code: '42501',
      });
    });
  });

  it('enforces tenant foreign keys, validity and unique identity for owner provisioning', async () => {
    await transaction(async (client) => {
      const a = randomUUID();
      const b = randomUUID();
      const ea = await seed(client, a, 1);
      const eb = await seed(client, b, 2);
      await client.query(`SET LOCAL ROLE ${quote(String(fixture.worker.options.user))}`);
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [a]);
      const values = [a, 123, 'reviewer', ea];
      expect(await attempt(client, insert, [a, 123, 'reviewer', eb])).toEqual({
        count: null,
        code: '23503',
      });
      for (const days of [0, -1]) {
        expect(await attempt(client, insertWithDuration(days), values)).toEqual({
          count: null,
          code: '23514',
        });
      }
      expect(await attempt(client, insert, [b, 123, 'reviewer', eb])).toEqual({
        count: null,
        code: '42501',
      });
      await client.query(insert, values);
      expect(await attempt(client, insert, values)).toEqual({ count: null, code: '23505' });
      expect(
        (
          await client.query(
            'UPDATE developer_review_credentials SET enabled=false WHERE tenant_id=$1 RETURNING enabled',
            [a],
          )
        ).rows,
      ).toEqual([{ enabled: false }]);
      expect(
        (await client.query('DELETE FROM developer_review_credentials WHERE tenant_id=$1', [a]))
          .rowCount,
      ).toBe(1);
    });
  });

  it('protects synthetic entitlement and billing authority without blocking ordinary tenant updates', async () => {
    await transaction(async (client) => {
      const synthetic = '4bceca2b-8246-84fa-be81-1d9a5f874e6e';
      const ordinary = randomUUID();
      const syntheticEntitlement = await seed(client, synthetic, 1);
      const ordinaryEntitlement = await seed(client, ordinary, 2);
      await client.query("UPDATE entitlements SET key='ctr_developer_mock_review' WHERE id=$1", [
        syntheticEntitlement,
      ]);
      for (const table of [
        'entitlements',
        'billing_accounts',
        'billing_channels',
        'subscriptions',
      ]) {
        await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${quote(table)} TO ${role}`);
      }
      await client.query(`SET LOCAL ROLE ${role}`);
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [synthetic]);
      for (const table of ['billing_accounts', 'billing_channels', 'subscriptions']) {
        expect(
          await attempt(
            client,
            `UPDATE ${quote(table)} SET tenant_id=tenant_id WHERE tenant_id=$1`,
            [synthetic],
          ),
        ).toEqual({ count: null, code: '42501' });
        expect(
          await attempt(client, `DELETE FROM ${quote(table)} WHERE tenant_id=$1`, [synthetic]),
        ).toEqual({ count: null, code: '42501' });
      }
      expect(
        await attempt(client, "UPDATE entitlements SET key='ordinary' WHERE id=$1", [
          syntheticEntitlement,
        ]),
      ).toEqual({ count: null, code: '42501' });
      expect(
        await attempt(client, 'DELETE FROM entitlements WHERE id=$1', [syntheticEntitlement]),
      ).toEqual({ count: null, code: '42501' });
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [ordinary]);
      expect(
        await attempt(
          client,
          "UPDATE entitlements SET key='ctr_developer_mock_review' WHERE id=$1",
          [ordinaryEntitlement],
        ),
      ).toEqual({ count: null, code: '42501' });
      expect(
        await attempt(client, "UPDATE entitlements SET key='ordinary' WHERE id=$1", [
          ordinaryEntitlement,
        ]),
      ).toEqual({ count: 1, code: undefined });
      for (const table of ['billing_accounts', 'billing_channels', 'subscriptions']) {
        expect(
          await attempt(
            client,
            `UPDATE ${quote(table)} SET tenant_id=tenant_id WHERE tenant_id=$1`,
            [ordinary],
          ),
        ).toEqual({ count: 1, code: undefined });
      }
    });
  });

  it('refuses rollback with credentials and allows it when empty', async () => {
    const down = readFileSync(
      fileURLToPath(
        new URL('../migrations/0056_developer_review_grants.down.sql', import.meta.url),
      ),
      'utf8',
    );
    await transaction(async (client) => {
      const tenant = randomUUID();
      const entitlement = await seed(client, tenant, 1);
      await client.query(insert, [tenant, 123, 'reviewer', entitlement]);
      expect(await attempt(client, down)).toEqual({ count: null, code: '23514' });
      expect(
        (await client.query('SELECT count(*)::int AS count FROM developer_review_credentials'))
          .rows[0].count,
      ).toBe(1);
      await client.query('DELETE FROM developer_review_credentials');
      await client.query(down);
      expect(
        (await client.query("SELECT to_regclass('developer_review_credentials') AS relation"))
          .rows[0].relation,
      ).toBeNull();
    });
  });
});
