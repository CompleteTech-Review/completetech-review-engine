import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool, PoolClient } from 'pg';
import { runMigrations } from '../src/index.js';
import { startDisposablePostgres, type DisposablePostgres } from './support/disposable-postgres.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);

describe.skipIf(!enabled)('Stripe to Marketplace cutover rehearsal', () => {
  let fixture: DisposablePostgres;
  let pool: Pool;
  let schema: string;

  beforeAll(async () => {
    fixture = await startDisposablePostgres();
    pool = fixture.admin;
    schema = fixture.schema;
    await runMigrations(fixture.worker, {
      directory: fileURLToPath(new URL('../migrations', import.meta.url)),
      schema,
    });
  }, 30_000);

  afterAll(async () => {
    await fixture?.close();
  });

  async function tenant(): Promise<string> {
    const id = randomUUID();
    await pool.query(`INSERT INTO "${schema}".tenants(id,slug,name) VALUES($1,$2,'Synthetic')`, [
      id,
      id,
    ]);
    return id;
  }

  async function account(client: PoolClient, tenantId: string): Promise<string> {
    const id = randomUUID();
    await client.query(`INSERT INTO "${schema}".billing_accounts(id,tenant_id) VALUES($1,$2)`, [
      id,
      tenantId,
    ]);
    return id;
  }

  async function channel(
    client: PoolClient,
    tenantId: string,
    accountId: string,
    kind: 'stripe' | 'marketplace',
    from: string,
    key: string = randomUUID(),
  ): Promise<void> {
    await client.query(
      `INSERT INTO "${schema}".billing_channels
         (tenant_id,billing_account_id,channel,authoritative,effective_from,idempotency_key)
       VALUES($1,$2,$3,true,$4,$5)`,
      [tenantId, accountId, kind, from, key],
    );
  }

  async function transaction(fn: (client: PoolClient) => Promise<void>): Promise<void> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await fn(client);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async function paidStripeTenant(): Promise<{ tenantId: string; accountId: string }> {
    const tenantId = await tenant();
    let accountId = '';
    await transaction(async (client) => {
      accountId = await account(client, tenantId);
      await channel(client, tenantId, accountId, 'stripe', '2020-01-01T00:00:00Z');
    });
    return { tenantId, accountId };
  }

  async function currentChannel(tenantId: string): Promise<string> {
    const role = `cutover_reader_${randomUUID().replaceAll('-', '')}`;
    await pool.query(`CREATE ROLE "${role}" NOLOGIN`);
    await pool.query(`GRANT USAGE ON SCHEMA "${schema}" TO "${role}"`);
    await pool.query(
      `GRANT SELECT ON "${schema}".tenants, "${schema}".billing_accounts, "${schema}".billing_channels TO "${role}"`,
    );
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL ROLE "${role}"`);
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
      const result = await client.query<{ channel: string }>(
        `SELECT "${schema}".current_billing_channel() AS channel`,
      );
      await client.query('COMMIT');
      return result.rows[0]!.channel;
    } finally {
      client.release();
      await pool.query(`DROP OWNED BY "${role}"`);
      await pool.query(`DROP ROLE "${role}"`);
    }
  }

  async function sourcesAt(accountId: string, instant: string): Promise<string[]> {
    const result = await pool.query<{ channel: string }>(
      `SELECT channel FROM "${schema}".billing_channels
       WHERE billing_account_id=$1 AND authoritative AND effective_from <= $2
         AND (effective_to IS NULL OR $2 < effective_to)
       ORDER BY channel`,
      [accountId, instant],
    );
    return result.rows.map((row) => row.channel);
  }

  async function schedule(
    tenantId: string,
    accountId: string,
    cutover: string,
    key: string,
  ): Promise<void> {
    await transaction(async (client) => {
      const replay = await client.query<{ channel: string; effective_from: Date }>(
        `SELECT channel,effective_from FROM "${schema}".billing_channels
         WHERE tenant_id=$1 AND idempotency_key=$2`,
        [tenantId, key],
      );
      if (replay.rowCount) {
        if (
          replay.rowCount === 1 &&
          replay.rows[0]?.channel === 'marketplace' &&
          replay.rows[0].effective_from.toISOString() === new Date(cutover).toISOString()
        )
          return;
        throw new Error('idempotency key was reused with a different cutover');
      }
      const closed = await client.query(
        `UPDATE "${schema}".billing_channels SET effective_to=$1
         WHERE billing_account_id=$2 AND channel='stripe' AND authoritative AND effective_to IS NULL`,
        [cutover, accountId],
      );
      if (closed.rowCount !== 1) throw new Error('Stripe interval is no longer open');
      await channel(client, tenantId, accountId, 'marketplace', cutover, key);
    });
  }

  async function withdraw(accountId: string, tenantId: string, cutover: string, key: string) {
    await transaction(async (client) => {
      const deleted = await client.query(
        `DELETE FROM "${schema}".billing_channels
         WHERE tenant_id=$1 AND idempotency_key=$2 AND channel='marketplace' AND effective_from=$3`,
        [tenantId, key, cutover],
      );
      if (deleted.rowCount !== 1) throw new Error('scheduled Marketplace interval was not found');
      const restored = await client.query(
        `UPDATE "${schema}".billing_channels SET effective_to=NULL
         WHERE billing_account_id=$1 AND channel='stripe' AND effective_to=$2
           AND effective_to > clock_timestamp()`,
        [accountId, cutover],
      );
      if (restored.rowCount !== 1) throw new Error('scheduled Stripe interval is not withdrawable');
    });
  }

  it('schedules adjacent authority, preserves the other tenant, and resolves at cutover', async () => {
    const paid = await paidStripeTenant();
    const other = await paidStripeTenant();
    const cutover = new Date(Date.now() + 2_000).toISOString();

    await schedule(paid.tenantId, paid.accountId, cutover, `schedule:${randomUUID()}`);
    expect(await sourcesAt(paid.accountId, cutover)).toEqual(['marketplace']);
    expect(
      await sourcesAt(paid.accountId, new Date(Date.parse(cutover) - 1).toISOString()),
    ).toEqual(['stripe']);
    expect(await sourcesAt(other.accountId, cutover)).toEqual(['stripe']);
    expect(await currentChannel(paid.tenantId)).toBe('stripe');
    expect(await currentChannel(other.tenantId)).toBe('stripe');

    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(0, Date.parse(cutover) - Date.now() + 100)),
    );
    expect(await currentChannel(paid.tenantId)).toBe('marketplace');
    expect(await currentChannel(other.tenantId)).toBe('stripe');
    const history = await pool.query<{ channel: string; effective_to: Date | null }>(
      `SELECT channel,effective_to FROM "${schema}".billing_channels
       WHERE billing_account_id=$1 AND authoritative ORDER BY effective_from`,
      [paid.accountId],
    );
    expect(history.rows.map((row) => row.channel)).toEqual(['stripe', 'marketplace']);
    expect(history.rows[0]?.effective_to?.toISOString()).toBe(new Date(cutover).toISOString());
  });

  it('withdraws before the boundary atomically and treats an exact retry as a no-op', async () => {
    const paid = await paidStripeTenant();
    const cutover = new Date(Date.now() + 60_000).toISOString();
    const key = `schedule:${randomUUID()}`;
    await schedule(paid.tenantId, paid.accountId, cutover, key);
    await schedule(paid.tenantId, paid.accountId, cutover, key);
    const retry = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "${schema}".billing_channels
       WHERE tenant_id=$1 AND idempotency_key=$2`,
      [paid.tenantId, key],
    );
    expect(retry.rows[0]?.count).toBe('1');

    await expect(withdraw(paid.accountId, paid.tenantId, cutover, 'wrong-key')).rejects.toThrow(
      'scheduled Marketplace interval was not found',
    );
    expect(await sourcesAt(paid.accountId, cutover)).toEqual(['marketplace']);
    await withdraw(paid.accountId, paid.tenantId, cutover, key);
    expect(await currentChannel(paid.tenantId)).toBe('stripe');
    expect(await sourcesAt(paid.accountId, cutover)).toEqual(['stripe']);
    expect(await sourcesAt(paid.accountId, '2021-01-01T00:00:00Z')).toEqual(['stripe']);
  });

  it('rejects stale withdrawal after cutover without changing history', async () => {
    const paid = await paidStripeTenant();
    const cutover = new Date(Date.now() + 1_000).toISOString();
    const key = `schedule:${randomUUID()}`;
    await schedule(paid.tenantId, paid.accountId, cutover, key);
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(0, Date.parse(cutover) - Date.now() + 100)),
    );
    await expect(withdraw(paid.accountId, paid.tenantId, cutover, key)).rejects.toThrow(
      'scheduled Stripe interval is not withdrawable',
    );
    expect(await currentChannel(paid.tenantId)).toBe('marketplace');
    expect(await sourcesAt(paid.accountId, cutover)).toEqual(['marketplace']);
    expect(await sourcesAt(paid.accountId, '2021-01-01T00:00:00Z')).toEqual(['stripe']);
  });

  it('serializes simultaneous scheduling attempts and rolls a failed transition back', async () => {
    const paid = await paidStripeTenant();
    const cutover = new Date(Date.now() + 60_000).toISOString();
    const attempts = [randomUUID(), randomUUID()].map((key) =>
      schedule(paid.tenantId, paid.accountId, cutover, `schedule:${key}`),
    );
    const outcomes = await Promise.allSettled(attempts);
    expect(outcomes.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(await sourcesAt(paid.accountId, cutover)).toEqual(['marketplace']);

    const rollbackTenant = await paidStripeTenant();
    const rollbackCutover = new Date(Date.now() + 60_000).toISOString();
    await expect(
      transaction(async (client) => {
        await client.query(
          `UPDATE "${schema}".billing_channels SET effective_to=$1
           WHERE billing_account_id=$2 AND channel='stripe' AND effective_to IS NULL`,
          [rollbackCutover, rollbackTenant.accountId],
        );
        await channel(
          client,
          rollbackTenant.tenantId,
          rollbackTenant.accountId,
          'marketplace',
          rollbackCutover,
        );
        await channel(
          client,
          rollbackTenant.tenantId,
          rollbackTenant.accountId,
          'marketplace',
          rollbackCutover,
        );
      }),
    ).rejects.toThrow();
    expect(await currentChannel(rollbackTenant.tenantId)).toBe('stripe');
    expect(await sourcesAt(rollbackTenant.accountId, rollbackCutover)).toEqual(['stripe']);
  });
});
