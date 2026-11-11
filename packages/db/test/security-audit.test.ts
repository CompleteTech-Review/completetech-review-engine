import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { writeUnknownTenantDenial, type SecurityDenial } from '../src/security-audit.js';
import { withMigrationFixture } from './support/migration-fixture.js';

const directory = fileURLToPath(new URL('../migrations/', import.meta.url));
const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const event = (): SecurityDenial => ({
  id: randomUUID(),
  actor: { status: 'unresolved' },
  action: 'unknown',
  scope: 'unknown',
  reason: 'tenant_unresolved',
});

describe.skipIf(!enabled)('security denial storage', () => {
  it('persists truthful denials, retries safely, and protects the append-only history', async () => {
    await withMigrationFixture(directory, async ({ pool, schema, up }) => {
      await up();
      pool.options.connectionTimeoutMillis = 2000;
      pool.on('connect', (client) => {
        void client.query(`SET search_path TO "${schema}", public`);
      });
      try {
        const first = event();
        await Promise.all(Array.from({ length: 4 }, () => writeUnknownTenantDenial(pool, first)));
        const verified: SecurityDenial = {
          ...event(),
          actor: { status: 'verified', type: 'user', id: 'user:42' },
          headSha: 'a'.repeat(40),
          correlationId: randomUUID(),
        };
        await writeUnknownTenantDenial(pool, verified);
        await writeUnknownTenantDenial(pool, verified);
        const rows = await pool.query('SELECT * FROM security_audit_events ORDER BY actor_status');
        expect(rows.rowCount).toBe(2);
        expect(rows.rows[0]).toMatchObject({
          outcome: 'deny',
          actor_status: 'unresolved',
          actor_id: null,
        });
        expect(rows.rows[1]).toMatchObject({
          outcome: 'deny',
          actor_status: 'verified',
          actor_id: 'user:42',
        });
        await expect(
          writeUnknownTenantDenial(pool, { ...first, reason: 'access_denied' }),
        ).rejects.toThrow('Conflicting');
        await expect(
          writeUnknownTenantDenial(pool, { ...first, token: 'secret' } as SecurityDenial),
        ).rejects.toThrow('Invalid');
        await expect(
          writeUnknownTenantDenial(pool, {
            ...first,
            actor: { status: 'verified', type: 'user', id: 'x'.repeat(129) },
          }),
        ).rejects.toThrow('Invalid');
        await expect(
          pool.query(
            "INSERT INTO security_audit_events (id, outcome, actor_status, action, scope, reason) VALUES ($1, 'allow', 'unresolved', 'unknown', 'unknown', 'access_denied')",
            [randomUUID()],
          ),
        ).rejects.toThrow();
        for (const sql of [
          'UPDATE security_audit_events SET reason = reason',
          'DELETE FROM security_audit_events',
          'TRUNCATE security_audit_events',
          'TRUNCATE security_audit_events CASCADE',
        ])
          await expect(pool.query(sql)).rejects.toThrow('append-only');
        const ambiguous = event();
        const simulated = {
          options: { connectionTimeoutMillis: 2000 },
          connect: async () => {
            const client = await pool.connect();
            return {
              query: async (sql: string, values?: unknown[]) => {
                const result = await client.query(sql, values);
                if (sql === 'COMMIT') throw new Error('lost commit response');
                return result;
              },
              release: () => client.release(),
            };
          },
        } as unknown as Pool;
        await expect(writeUnknownTenantDenial(simulated, ambiguous)).rejects.toThrow(
          'lost commit response',
        );
        await writeUnknownTenantDenial(pool, ambiguous);
        expect(
          (await pool.query('SELECT id FROM security_audit_events WHERE id = $1', [ambiguous.id]))
            .rowCount,
        ).toBe(1);
        const unavailable = {
          options: { connectionTimeoutMillis: 2000 },
          connect: async () => {
            throw new Error('unavailable');
          },
        } as unknown as Pool;
        await expect(writeUnknownTenantDenial(unavailable, event())).rejects.toThrow(
          'Security audit unavailable',
        );
        const base: SecurityDenial = {
          ...event(),
          actor: { status: 'verified', type: 'user', id: 'verified:1' },
          correlationId: randomUUID(),
          headSha: 'b'.repeat(40),
        };
        await writeUnknownTenantDenial(pool, base);
        const conflicts: SecurityDenial[] = [
          { ...base, actor: { status: 'unresolved' } },
          { ...base, actor: { status: 'verified', type: 'system', id: 'verified:1' } },
          { ...base, actor: { status: 'verified', type: 'user', id: 'verified:2' } },
          { ...base, action: 'review' },
          { ...base, scope: 'tenant' },
          { ...base, reason: 'access_denied' },
          (({ correlationId: _ignored, ...rest }) => rest)(base),
          { ...base, correlationId: randomUUID() },
          (({ headSha: _ignored, ...rest }) => rest)(base),
          { ...base, headSha: 'c'.repeat(40) },
        ];
        const before = (
          await pool.query('SELECT * FROM security_audit_events WHERE id = $1', [base.id])
        ).rows;
        for (const conflict of conflicts) {
          await expect(writeUnknownTenantDenial(pool, conflict)).rejects.toThrow(
            'Conflicting security denial id',
          );
          expect(
            (await pool.query('SELECT * FROM security_audit_events WHERE id = $1', [base.id])).rows,
          ).toEqual(before);
        }
        const empty = event();
        await writeUnknownTenantDenial(pool, empty);
        for (const conflict of [
          { ...empty, correlationId: randomUUID() },
          { ...empty, headSha: 'a'.repeat(40) },
          { ...empty, actor: { status: 'verified', type: 'user', id: 'x' } },
        ] as SecurityDenial[]) {
          await expect(writeUnknownTenantDenial(pool, conflict)).rejects.toThrow(
            'Conflicting security denial id',
          );
        }
        const invalid: unknown[] = [
          { ...event(), id: 'bad-id' },
          { ...event(), correlationId: 'bad-id' },
          { ...event(), correlationId: null },
          { ...event(), headSha: 'bad-head' },
          { ...event(), headSha: null },
          { ...event(), action: 'bad' },
          { ...event(), scope: 'bad' },
          { ...event(), reason: 'bad' },
          { ...event(), actor: { status: 'unresolved', id: 'spoof' } },
          { ...event(), actor: { status: 'verified', type: 'bad', id: 'x' } },
          { ...event(), actor: { status: 'verified', type: 'user' } },
          { ...event(), actor: { status: 'verified', type: 'user', id: 'line\nbreak' } },
          { ...event(), raw: 'secret' },
        ];
        const count = (await pool.query('SELECT count(*) AS n FROM security_audit_events')).rows[0]
          .n;
        const neverConnect = {
          connect: () => {
            throw new Error('validation reached database');
          },
        } as unknown as Pool;
        for (const item of invalid) {
          await expect(
            writeUnknownTenantDenial(neverConnect, item as SecurityDenial),
          ).rejects.toThrow(/^Invalid security denial( actor)?$/);
          await expect(writeUnknownTenantDenial(pool, item as SecurityDenial)).rejects.toThrow(
            /^Invalid security denial( actor)?$/,
          );
        }
        expect(
          (await pool.query('SELECT count(*) AS n FROM security_audit_events')).rows[0].n,
        ).toBe(count);

        // Hold a conflicting uncommitted row and then an exclusive table lock.
        const holder = await pool.connect();
        try {
          const blocked = event();
          await holder.query('BEGIN');
          await holder.query(
            "INSERT INTO security_audit_events (id, actor_status, action, scope, reason) VALUES ($1, 'unresolved', 'unknown', 'unknown', 'tenant_unresolved')",
            [blocked.id],
          );
          const started = Date.now();
          await expect(writeUnknownTenantDenial(pool, blocked)).rejects.toThrow();
          expect(Date.now() - started).toBeLessThan(6000);
          await holder.query('ROLLBACK');
          expect(
            (await pool.query('SELECT id FROM security_audit_events WHERE id = $1', [blocked.id]))
              .rowCount,
          ).toBe(0);
          await holder.query('BEGIN');
          await holder.query('LOCK TABLE security_audit_events IN ACCESS EXCLUSIVE MODE');
          const locked = event();
          const lockStarted = Date.now();
          await expect(writeUnknownTenantDenial(pool, locked)).rejects.toThrow();
          expect(Date.now() - lockStarted).toBeLessThan(6000);
          await holder.query('ROLLBACK');
          expect(
            (await pool.query('SELECT id FROM security_audit_events WHERE id = $1', [locked.id]))
              .rowCount,
          ).toBe(0);
          await writeUnknownTenantDenial(pool, locked);
        } finally {
          await holder.query('ROLLBACK');
          holder.release();
        }

        const limited = new Pool({
          ...pool.options,
          password: pool.options.password,
          max: 1,
          options: `-c search_path=${schema},public`,
        });
        try {
          const held = await limited.connect();
          const blocked = event();
          const acquisitionStarted = Date.now();
          await expect(writeUnknownTenantDenial(limited, blocked)).rejects.toThrow(
            'Security audit unavailable',
          );
          expect(Date.now() - acquisitionStarted).toBeLessThan(6000);
          expect(limited.waitingCount).toBe(0);
          held.release();
          // Let the timed-out acquisition receive and discard its late client.
          await new Promise((resolve) => setTimeout(resolve, 100));
          expect(
            (
              await limited.query('SELECT id FROM security_audit_events WHERE id = $1', [
                blocked.id,
              ])
            ).rowCount,
          ).toBe(0);
          await writeUnknownTenantDenial(limited, blocked);
        } finally {
          await limited.end();
        }
        await pool.query(`CREATE TABLE audit_setting_probe (setting text NOT NULL);
          CREATE FUNCTION audit_setting_probe_fn() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN INSERT INTO audit_setting_probe VALUES (current_setting('synchronous_commit')); RETURN NEW; END $$;
          CREATE TRIGGER audit_setting_probe_trigger AFTER INSERT ON security_audit_events
          FOR EACH ROW EXECUTE FUNCTION audit_setting_probe_fn()`);
        for (const setting of ['off', 'local', 'remote_write', 'remote_apply']) {
          const configured = new Pool({
            ...pool.options,
            password: pool.options.password,
            max: 1,
            options: `-c search_path=${schema},public -c synchronous_commit=${setting}`,
          });
          try {
            await writeUnknownTenantDenial(configured, event());
            const observed = await configured.query(
              'SELECT setting FROM audit_setting_probe ORDER BY ctid DESC LIMIT 1',
            );
            expect(observed.rows[0].setting).toBe(setting === 'off' ? 'on' : setting);
            expect(
              (await configured.query('SHOW synchronous_commit')).rows[0].synchronous_commit,
            ).toBe(setting);
          } finally {
            await configured.end();
          }
        }
        const business = await pool.connect();
        try {
          await business.query('BEGIN');
          const independent = event();
          await writeUnknownTenantDenial(pool, independent);
          await business.query('ROLLBACK');
          expect(
            (
              await pool.query('SELECT id FROM security_audit_events WHERE id = $1', [
                independent.id,
              ])
            ).rowCount,
          ).toBe(1);
        } finally {
          business.release();
        }
        // Isolated fault injection: break the actor consistency constraint temporarily
        // so the status predicate is independently observable, then restore it.
        const corrupted = event();
        await pool.query(
          'ALTER TABLE security_audit_events DROP CONSTRAINT security_audit_events_check',
        );
        try {
          await pool.query(
            "INSERT INTO security_audit_events (id, actor_status, action, scope, reason) VALUES ($1, 'verified', 'unknown', 'unknown', 'tenant_unresolved')",
            [corrupted.id],
          );
          await expect(writeUnknownTenantDenial(pool, corrupted)).rejects.toThrow(
            'Conflicting security denial id',
          );
        } finally {
          await pool.query(
            'ALTER TABLE security_audit_events DISABLE TRIGGER security_audit_events_append_only',
          );
          await pool.query('DELETE FROM security_audit_events WHERE id = $1', [corrupted.id]);
          await pool.query(
            'ALTER TABLE security_audit_events ENABLE TRIGGER security_audit_events_append_only',
          );
          await pool.query(
            "ALTER TABLE security_audit_events ADD CONSTRAINT security_audit_events_check CHECK ((actor_status = 'unresolved' AND actor_type IS NULL AND actor_id IS NULL) OR (actor_status = 'verified' AND actor_type IS NOT NULL AND actor_id IS NOT NULL))",
          );
        }
      } finally {
        pool.removeAllListeners('connect');
      }
    });
  });
});

it('discards a client after rollback fails', async () => {
  const commands: string[] = [];
  let discarded: boolean | undefined;
  const fake = {
    options: { connectionTimeoutMillis: 2000 },
    connect: async () => ({
      query: async (sql: string) => {
        commands.push(sql);
        if (sql.startsWith('INSERT')) throw new Error('insert failed');
        if (sql === 'ROLLBACK') throw new Error('rollback failed');
        return { rows: [] };
      },
      release: (value: boolean) => {
        discarded = value;
      },
    }),
  } as unknown as Pool;
  await expect(writeUnknownTenantDenial(fake, event())).rejects.toThrow('insert failed');
  expect(commands[0]).toBe('BEGIN ISOLATION LEVEL READ COMMITTED');
  expect(commands.at(-1)).toBe('ROLLBACK');
  expect(discarded).toBe(true);
});

it('discards the connection when a client operation never completes', async () => {
  let discarded: boolean | undefined;
  const fake = {
    options: { connectionTimeoutMillis: 2000 },
    connect: async () => ({
      query: () => new Promise(() => {}),
      release: (value: boolean) => {
        discarded = value;
      },
    }),
  } as unknown as Pool;
  await expect(writeUnknownTenantDenial(fake, event())).rejects.toThrow(
    'Security audit unavailable',
  );
  expect(discarded).toBe(true);
});

it('rejects pools without a bounded acquisition timeout', async () => {
  for (const timeout of [undefined, 0, -1, 2001, Infinity]) {
    const fake = {
      options: { connectionTimeoutMillis: timeout },
      connect: () => {
        throw new Error('unexpected connection');
      },
    } as unknown as Pool;
    await expect(writeUnknownTenantDenial(fake, event())).rejects.toThrow(
      'Security audit unavailable',
    );
  }
});

it('discards a client delivered after acquisition timed out', async () => {
  let deliver!: (client: unknown) => void;
  let discarded: boolean | undefined;
  const fake = {
    options: { connectionTimeoutMillis: 2000 },
    connect: () =>
      new Promise((resolve) => {
        deliver = resolve;
      }),
  } as unknown as Pool;
  await expect(writeUnknownTenantDenial(fake, event())).rejects.toThrow(
    'Security audit unavailable',
  );
  deliver({
    release: (value: boolean) => {
      discarded = value;
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  expect(discarded).toBe(true);
});
