import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool, PoolClient } from 'pg';
import { runMigrations } from '../src/index.js';
import { startDisposablePostgres, type DisposablePostgres } from './support/disposable-postgres.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);

describe.skipIf(!enabled)('effective billing authority', () => {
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
    from: string,
    to: string | null = null,
  ): Promise<void> {
    await client.query(
      `INSERT INTO "${schema}".billing_channels(tenant_id,billing_account_id,channel,authoritative,effective_from,effective_to,idempotency_key) VALUES($1,$2,'invoice',true,$3,$4,$5)`,
      [tenantId, accountId, from, to, randomUUID()],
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
  it('allows pre-onboarding but rejects future-only authority', async () => {
    const t = await tenant();
    await expect(
      transaction(async (c) => {
        const a = await account(c, t);
        await channel(c, t, a, '2100-01-01');
      }),
    ).rejects.toThrow('exactly one authoritative billing channel');
  });
  it('accepts authority starting at onboarding after the transaction began', async () => {
    const t = await tenant();
    await transaction(async (c) => {
      const a = await account(c, t);
      const result = await c.query<{ effective: boolean }>(
        `INSERT INTO "${schema}".billing_channels
           (tenant_id,billing_account_id,channel,authoritative,effective_from,idempotency_key)
         VALUES($1,$2,'invoice',true,statement_timestamp(),$3)
         RETURNING effective_from > transaction_timestamp() AS effective`,
        [t, a, randomUUID()],
      );
      expect(result.rows[0]?.effective).toBe(true);
    });
  });
  it('permits adjacent transitions and rejects gaps and overlaps', async () => {
    const t = await tenant();
    let a = '';
    await transaction(async (c) => {
      a = await account(c, t);
      await channel(c, t, a, '2020-01-01');
    });
    await transaction(async (c) => {
      await c.query(
        `UPDATE "${schema}".billing_channels SET effective_to='2100-01-01' WHERE billing_account_id=$1`,
        [a],
      );
      await channel(c, t, a, '2100-01-01');
    });
    await expect(
      transaction(async (c) => {
        await c.query(
          `UPDATE "${schema}".billing_channels SET effective_to='2099-01-01' WHERE billing_account_id=$1 AND effective_to IS NOT NULL`,
          [a],
        );
      }),
    ).rejects.toThrow('exactly one authoritative billing channel');
    await expect(
      transaction(async (c) => {
        await channel(c, t, a, '2099-01-01', '2101-01-01');
      }),
    ).rejects.toThrow('billing_channels_authority_no_overlap');
  });
  it('checks both tenants when a channel moves and permits account deletion', async () => {
    const t = await tenant();
    const other = await tenant();
    let a = '';
    let b = '';
    await transaction(async (c) => {
      a = await account(c, t);
      await channel(c, t, a, '2020-01-01');
      b = await account(c, other);
      await channel(c, other, b, '2020-01-01');
    });
    await expect(
      transaction(async (c) => {
        await c.query(`DELETE FROM "${schema}".billing_channels WHERE billing_account_id=$1`, [b]);
        await c.query(
          `UPDATE "${schema}".billing_channels SET tenant_id=$1, billing_account_id=$2 WHERE billing_account_id=$3`,
          [other, b, a],
        );
      }),
    ).rejects.toThrow('exactly one authoritative billing channel');
    await pool.query(`DELETE FROM "${schema}".billing_accounts WHERE id=$1`, [a]);
  });
  it('serializes concurrent removals and does not commit a gap', async () => {
    const t = await tenant();
    let a = '';
    await transaction(async (c) => {
      a = await account(c, t);
      await channel(c, t, a, '2020-01-01', '2100-01-01');
      await channel(c, t, a, '2100-01-01');
    });
    const one = await pool.connect();
    const two = await pool.connect();
    try {
      await one.query('BEGIN');
      await two.query('BEGIN');
      await one.query(
        `DELETE FROM "${schema}".billing_channels WHERE billing_account_id=$1 AND effective_to IS NOT NULL`,
        [a],
      );
      const pending = two.query(
        `DELETE FROM "${schema}".billing_channels WHERE billing_account_id=$1 AND effective_to IS NULL`,
        [a],
      );
      await expect(one.query('COMMIT')).rejects.toThrow(
        'exactly one authoritative billing channel',
      );
      await pending;
      await expect(two.query('COMMIT')).rejects.toThrow(
        'exactly one authoritative billing channel',
      );
    } finally {
      await one.query('ROLLBACK');
      await two.query('ROLLBACK');
      one.release();
      two.release();
    }
  });
  it('checks deferred changes under forced RLS even if tenant context changes', async () => {
    const t = await tenant();
    const other = await tenant();
    const role = `authority_${randomUUID().replaceAll('-', '')}`;
    await pool.query(`CREATE ROLE "${role}" NOLOGIN`);
    await pool.query(`GRANT USAGE ON SCHEMA "${schema}" TO "${role}"`);
    await pool.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON "${schema}".billing_accounts, "${schema}".billing_channels TO "${role}"`,
    );
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SET LOCAL ROLE "${role}"`);
      await c.query("SELECT set_config('app.tenant_id',$1,true)", [t]);
      await account(c, t);
      await c.query("SELECT set_config('app.tenant_id',$1,true)", [other]);
      await expect(c.query('COMMIT')).rejects.toThrow('exactly one authoritative billing channel');
    } finally {
      await c.query('ROLLBACK');
      c.release();
      await pool.query(`DROP OWNED BY "${role}"`);
      await pool.query(`DROP ROLE "${role}"`);
    }
  });
  it('rejects inconsistent pre-existing histories during migration', async () => {
    const t = await tenant();
    const c = await fixture.worker.connect();
    const down = readFileSync(
      new URL('../migrations/0060_billing_channel_authority.down.sql', import.meta.url),
      'utf8',
    );
    const up = readFileSync(
      new URL('../migrations/0060_billing_channel_authority.sql', import.meta.url),
      'utf8',
    );
    try {
      await c.query('BEGIN');
      await c.query(`SET LOCAL search_path TO "${schema}", public`);
      await c.query(down);
      await c.query("SELECT set_config('app.tenant_id',$1,true)", [t]);
      const a = await account(c, t);
      await channel(c, t, a, '2100-01-01');
      await c.query('SET CONSTRAINTS ALL IMMEDIATE');
      await expect(c.query(up)).rejects.toThrow(
        'account lacks continuous current and future authority',
      );
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
  it('rejects pre-existing overlapping historical authority during migration', async () => {
    const t = await tenant();
    const c = await fixture.worker.connect();
    const down = readFileSync(
      new URL('../migrations/0060_billing_channel_authority.down.sql', import.meta.url),
      'utf8',
    );
    const up = readFileSync(
      new URL('../migrations/0060_billing_channel_authority.sql', import.meta.url),
      'utf8',
    );
    try {
      await c.query('BEGIN');
      await c.query(`SET LOCAL search_path TO "${schema}", public`);
      await c.query(down);
      await c.query("SELECT set_config('app.tenant_id',$1,true)", [t]);
      const a = await account(c, t);
      await channel(c, t, a, '2020-01-01');
      await channel(c, t, a, '2021-01-01', '2022-01-01');
      await c.query('SET CONSTRAINTS ALL IMMEDIATE');
      await expect(c.query(up)).rejects.toThrow('overlapping authoritative history');
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
  it('resolves the current tenant channel without provisioning and fails closed', async () => {
    const t = await tenant();
    const other = await tenant();
    const role = `channel_reader_${randomUUID().replaceAll('-', '')}`;
    await pool.query(`CREATE ROLE "${role}" NOLOGIN`);
    await pool.query(`GRANT USAGE ON SCHEMA "${schema}" TO "${role}"`);
    await pool.query(
      `GRANT SELECT ON "${schema}".tenants, "${schema}".billing_accounts, "${schema}".billing_channels TO "${role}"`,
    );
    const c = await pool.connect();
    const lookup = `SELECT "${schema}".current_billing_channel() AS channel`;
    try {
      await c.query('BEGIN');
      await c.query(`SET LOCAL ROLE "${role}"`);
      await c.query("SELECT set_config('app.tenant_id',$1,true)", [t]);
      expect((await c.query(lookup)).rows[0]?.channel).toBe('disabled');
      expect(
        (await c.query(`SELECT count(*)::int AS n FROM "${schema}".billing_accounts`)).rows[0]?.n,
      ).toBe(0);
      await c.query('ROLLBACK');

      await transaction(async (writer) => {
        const a = await account(writer, t);
        await channel(writer, t, a, '2020-01-01', '2100-01-01');
        await writer.query(
          `INSERT INTO "${schema}".billing_channels(tenant_id,billing_account_id,channel,authoritative,effective_from,idempotency_key) VALUES($1,$2,'stripe',true,'2100-01-01',$3)`,
          [t, a, randomUUID()],
        );
      });
      await c.query('BEGIN');
      await c.query(`SET LOCAL ROLE "${role}"`);
      await c.query("SELECT set_config('app.tenant_id',$1,true)", [t]);
      expect((await c.query(lookup)).rows[0]?.channel).toBe('invoice');
      await c.query('CREATE TEMP TABLE billing_channels (tenant_id uuid)');
      expect((await c.query(lookup)).rows[0]?.channel).toBe('invoice');
      // A caller cannot supply another tenant as an argument to this function.
      await c.query('SAVEPOINT wrong_argument');
      await expect(
        c.query(`SELECT "${schema}".current_billing_channel($1::uuid)`, [other]),
      ).rejects.toMatchObject({ code: '42883' });
      await c.query('ROLLBACK TO SAVEPOINT wrong_argument');
      await c.query("SELECT set_config('app.tenant_id',$1,true)", [other]);
      expect((await c.query(lookup)).rows[0]?.channel).toBe('disabled');
      await c.query("SELECT set_config('app.tenant_id',$1,true)", [randomUUID()]);
      await expect(c.query(lookup)).rejects.toThrow('existing tenant');
      await c.query('ROLLBACK');
      await c.query('BEGIN');
      await c.query(`SET LOCAL ROLE "${role}"`);
      await c.query("SELECT set_config('app.tenant_id','',true)");
      await expect(c.query(lookup)).rejects.toThrow('valid tenant context');
      await c.query('ROLLBACK');

      await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await c.query(`SET LOCAL ROLE "${role}"`);
      await c.query("SELECT set_config('app.tenant_id',$1,true)", [t]);
      await expect(c.query(lookup)).rejects.toThrow('requires read committed');
      await c.query('ROLLBACK');
      await pool.query(`REVOKE SELECT ON "${schema}".billing_channels FROM "${role}"`);
      await c.query('BEGIN');
      await c.query(`SET LOCAL ROLE "${role}"`);
      await c.query("SELECT set_config('app.tenant_id',$1,true)", [t]);
      await expect(c.query(lookup)).rejects.toMatchObject({ code: '42501' });
      await c.query('ROLLBACK');
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.tenant_id',$1,true)", [t]);
      await expect(c.query(lookup)).rejects.toThrow('requires active row security');
      await c.query('ROLLBACK');
    } finally {
      await c.query('ROLLBACK');
      c.release();
      await pool.query(`DROP OWNED BY "${role}"`);
      await pool.query(`DROP ROLE "${role}"`);
    }
  });
  it('uses half-open boundaries and rejects missing or ambiguous configured authority', async () => {
    const t = await tenant();
    const role = `channel_boundary_${randomUUID().replaceAll('-', '')}`;
    await pool.query(`CREATE ROLE "${role}" NOLOGIN`);
    await pool.query(`GRANT USAGE ON SCHEMA "${schema}" TO "${role}"`);
    await pool.query(
      `GRANT SELECT ON "${schema}".tenants, "${schema}".billing_accounts, "${schema}".billing_channels TO "${role}"`,
    );
    let a = '';
    await transaction(async (c) => {
      a = await account(c, t);
      await channel(c, t, a, '2020-01-01');
    });
    const c = await pool.connect();
    const lookup = `SELECT "${schema}".current_billing_channel() AS channel`;
    try {
      await c.query('BEGIN');
      // Temporarily bypass write guards to exercise corrupted legacy/admin data.
      await c.query(`ALTER TABLE "${schema}".billing_channels DISABLE TRIGGER USER`);
      await c.query(
        `ALTER TABLE "${schema}".billing_channels DROP CONSTRAINT billing_channels_authority_no_overlap`,
      );
      await c.query(
        `UPDATE "${schema}".billing_channels SET effective_to=transaction_timestamp() WHERE billing_account_id=$1`,
        [a],
      );
      await c.query(
        `INSERT INTO "${schema}".billing_channels(tenant_id,billing_account_id,channel,authoritative,effective_from,idempotency_key) VALUES($1,$2,'stripe',true,transaction_timestamp(),$3)`,
        [t, a, randomUUID()],
      );
      await c.query(`SET LOCAL ROLE "${role}"`);
      await c.query("SELECT set_config('app.tenant_id',$1,true)", [t]);
      expect((await c.query(lookup)).rows[0]?.channel).toBe('stripe');
      await c.query('RESET ROLE');
      await c.query(
        `UPDATE "${schema}".billing_channels SET effective_from='2020-01-01' WHERE billing_account_id=$1 AND channel='stripe'`,
        [a],
      );
      await c.query(
        `UPDATE "${schema}".billing_channels SET effective_to='2100-01-01' WHERE billing_account_id=$1 AND channel='invoice'`,
        [a],
      );
      await c.query(`SET LOCAL ROLE "${role}"`);
      await c.query('SAVEPOINT ambiguous');
      await expect(c.query(lookup)).rejects.toThrow('missing or ambiguous');
      await c.query('ROLLBACK TO SAVEPOINT ambiguous');
      await c.query('RESET ROLE');
      await c.query(`DELETE FROM "${schema}".billing_channels WHERE billing_account_id=$1`, [a]);
      await c.query(`SET LOCAL ROLE "${role}"`);
      await expect(c.query(lookup)).rejects.toThrow('missing or ambiguous');
    } finally {
      await c.query('ROLLBACK');
      c.release();
      await pool.query(`DROP OWNED BY "${role}"`);
      await pool.query(`DROP ROLE "${role}"`);
    }
  });
  it('removes the resolver on downgrade', async () => {
    const c = await fixture.worker.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SET LOCAL search_path TO "${schema}", public`);
      await c.query(
        readFileSync(
          new URL('../migrations/0060_billing_channel_authority.down.sql', import.meta.url),
          'utf8',
        ),
      );
      expect(
        (await c.query(`SELECT to_regprocedure('${schema}.current_billing_channel()') AS fn`))
          .rows[0]?.fn,
      ).toBeNull();
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
  it('rejects truncate, which bypasses row triggers', async () => {
    await expect(pool.query(`TRUNCATE "${schema}".billing_channels`)).rejects.toThrow(
      'billing channels cannot be truncated',
    );
  });
  it('rejects snapshot isolation for authority changes', async () => {
    const t = await tenant();
    await expect(
      transaction(async (c) => {
        await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        await account(c, t);
      }),
    ).rejects.toThrow('requires read committed');
  });
});
