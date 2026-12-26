import { randomUUID } from 'node:crypto';
import { fork } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { Pool } from 'pg';
import { writeUnknownTenantDenial, type SecurityDenial } from '../src/security-audit.js';
import { withMigrationFixture } from './support/migration-fixture.js';

async function withAuditFixture<T>(
  directory: string,
  use: (fixture: {
    pool: Pool;
    owner: Pool;
    admin: Pool;
    schema: string;
    up: () => Promise<void>;
  }) => Promise<T>,
): Promise<T> {
  return withMigrationFixture(directory, async (fixture) => {
    const password = randomUUID();
    await fixture.admin.query(`CREATE ROLE ctr_audit LOGIN PASSWORD '${password}'`);
    await fixture.admin.query(`GRANT USAGE ON SCHEMA "${fixture.schema}" TO ctr_audit`);
    const pool = new Pool({
      ...fixture.pool.options,
      user: 'ctr_audit',
      password,
      connectionTimeoutMillis: 2000,
      options: `-c search_path=${fixture.schema},public`,
    });
    const owner = new Pool({
      ...fixture.pool.options,
      password: fixture.pool.options.password,
      connectionTimeoutMillis: 2000,
      options: `-c search_path=${fixture.schema},public`,
    });
    try {
      return await use({
        pool,
        owner,
        admin: fixture.admin,
        schema: fixture.schema,
        up: async () => {
          await fixture.up();
          await fixture.admin.query(
            `GRANT SELECT, INSERT ON "${fixture.schema}".security_audit_events TO ctr_audit`,
          );
        },
      });
    } finally {
      await Promise.all([pool.end(), owner.end()]);
    }
  });
}

const directory = fileURLToPath(new URL('../migrations/', import.meta.url));
const fakeEvents = { on: () => {}, once: () => {}, removeListener: () => {} };
const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const event = (): SecurityDenial => ({
  id: randomUUID(),
  actor: { status: 'unresolved' },
  action: 'unknown',
  scope: 'unknown',
  reason: 'tenant_unresolved',
});

describe.skipIf(!enabled)('security denial storage', () => {
  it('rejects migration, owner, bypass and tenant-data credentials before writing', async () => {
    await withAuditFixture(directory, async ({ pool, owner, admin, schema, up }) => {
      await up();
      for (const unsafe of [owner, admin]) {
        await expect(writeUnknownTenantDenial(unsafe, event())).rejects.toThrow(
          'Security audit unavailable',
        );
      }
      await admin.query('ALTER ROLE ctr_audit BYPASSRLS');
      try {
        await expect(writeUnknownTenantDenial(pool, event())).rejects.toThrow(
          'Security audit unavailable',
        );
      } finally {
        await admin.query('ALTER ROLE ctr_audit NOBYPASSRLS');
      }
      await admin.query(`GRANT SELECT ON "${schema}".tenants TO ctr_audit`);
      try {
        await expect(writeUnknownTenantDenial(pool, event())).rejects.toThrow(
          'Security audit unavailable',
        );
      } finally {
        await admin.query(`REVOKE SELECT ON "${schema}".tenants FROM ctr_audit`);
      }
      await admin.query(
        `CREATE VIEW "${schema}".unsafe_tenant_view AS SELECT * FROM "${schema}".tenants`,
      );
      await admin.query(`GRANT SELECT ON "${schema}".unsafe_tenant_view TO ctr_audit`);
      try {
        await expect(writeUnknownTenantDenial(pool, event())).rejects.toThrow(
          'Security audit unavailable',
        );
      } finally {
        await admin.query(`DROP VIEW "${schema}".unsafe_tenant_view`);
      }
      expect(
        (await admin.query(`SELECT count(*)::int AS n FROM "${schema}".security_audit_events`))
          .rows[0]?.n,
      ).toBe(0);
      await writeUnknownTenantDenial(pool, event());
    });
  });

  it('rejects column-only access to tenant tables and owner-executed views', async () => {
    await withAuditFixture(directory, async ({ pool, admin, schema, up }) => {
      await up();
      await admin.query(`GRANT SELECT (id) ON "${schema}".tenants TO ctr_audit`);
      try {
        await expect(writeUnknownTenantDenial(pool, event())).rejects.toThrow(
          'Security audit unavailable',
        );
      } finally {
        await admin.query(`REVOKE SELECT (id) ON "${schema}".tenants FROM ctr_audit`);
      }
      await admin.query(
        `CREATE VIEW "${schema}".column_leak AS SELECT id FROM "${schema}".tenants`,
      );
      try {
        await admin.query(`GRANT SELECT (id) ON "${schema}".column_leak TO ctr_audit`);
        await expect(writeUnknownTenantDenial(pool, event())).rejects.toThrow(
          'Security audit unavailable',
        );
      } finally {
        await admin.query(`DROP VIEW "${schema}".column_leak`);
      }
    });
  });

  it('persists truthful denials, retries safely, and protects the append-only history', async () => {
    await withAuditFixture(directory, async ({ pool, owner, schema, up }) => {
      await up();
      pool.options.connectionTimeoutMillis = 2000;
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
        ]) {
          await expect(pool.query(sql)).rejects.toThrow('permission denied');
          await expect(owner.query(sql)).rejects.toThrow('append-only');
        }
        const ambiguous = event();
        const simulated = {
          options: { connectionTimeoutMillis: 2000 },
          connect: async () => {
            const client = await pool.connect();
            return {
              on: client.on.bind(client),
              once: client.once.bind(client),
              removeListener: client.removeListener.bind(client),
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
          'Security audit unavailable',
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
        const holder = await owner.connect();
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
        await owner.query(`CREATE FUNCTION audit_setting_probe_fn() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN RAISE NOTICE 'audit_setting:%', current_setting('synchronous_commit'); RETURN NEW; END $$;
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
            const notices: string[] = [];
            configured.on('connect', (client) =>
              client.on('notice', (notice) => {
                if (notice.message !== undefined) notices.push(notice.message);
              }),
            );
            await writeUnknownTenantDenial(configured, event());
            expect(notices).toContain(`audit_setting:${setting === 'off' ? 'local' : setting}`);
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
        await owner.query(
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
          await owner.query(
            'ALTER TABLE security_audit_events DISABLE TRIGGER security_audit_events_append_only',
          );
          await owner.query('DELETE FROM security_audit_events WHERE id = $1', [corrupted.id]);
          await owner.query(
            'ALTER TABLE security_audit_events ENABLE TRIGGER security_audit_events_append_only',
          );
          await owner.query(
            "ALTER TABLE security_audit_events ADD CONSTRAINT security_audit_events_check CHECK ((actor_status = 'unresolved' AND actor_type IS NULL AND actor_id IS NULL) OR (actor_status = 'verified' AND actor_type IS NOT NULL AND actor_id IS NOT NULL))",
          );
        }
      } finally {
        pool.removeAllListeners('connect');
      }
    });
  });
});

describe.skipIf(!enabled)('server timeouts and local durability', () => {
  it('uses server lock and statement timeouts and reuses a clean connection', async () => {
    await withAuditFixture(directory, async ({ pool, owner, schema, up }) => {
      await up();
      const writer = new Pool({
        ...pool.options,
        password: pool.options.password,
        max: 1,
        connectionTimeoutMillis: 2000,
        options: `-c search_path=${schema},public`,
      });
      const holder = await owner.connect();
      try {
        const initial = await writer.query('SELECT pg_backend_pid() AS pid');
        const pid = initial.rows[0].pid;
        const check = async (input: SecurityDenial, expected: string, min: number, max: number) => {
          const start = Date.now();
          let caught: unknown;
          try {
            await writeUnknownTenantDenial(writer, input);
          } catch (error) {
            caught = error;
          }
          expect(caught).toBeInstanceOf(Error);
          expect((caught as Error).message).toBe(expected);
          expect(Object.keys(caught as Error)).toEqual([]);
          expect((caught as Error).cause).toBeUndefined();
          expect(Date.now() - start).toBeGreaterThan(min);
          expect(Date.now() - start).toBeLessThan(max);
          expect(writer.totalCount).toBe(1);
          expect(writer.idleCount).toBe(1);
          expect((await writer.query('SELECT pg_backend_pid() AS pid')).rows[0].pid).toBe(pid);
        };
        const same = event();
        await holder.query('BEGIN');
        await holder.query(
          `INSERT INTO "${schema}".security_audit_events (id, actor_status, action, scope, reason) VALUES ($1, 'unresolved', 'unknown', 'unknown', 'tenant_unresolved')`,
          [same.id],
        );
        await check(same, 'Security audit lock timeout', 1000, 3500);
        await holder.query('ROLLBACK');
        expect(
          (await writer.query('SELECT id FROM security_audit_events WHERE id = $1', [same.id]))
            .rowCount,
        ).toBe(0);
        await holder.query('BEGIN');
        await holder.query(`LOCK TABLE "${schema}".security_audit_events IN ACCESS EXCLUSIVE MODE`);
        const locked = event();
        await check(locked, 'Security audit lock timeout', 1000, 3500);
        await holder.query('ROLLBACK');
        expect(
          (await writer.query('SELECT id FROM security_audit_events WHERE id = $1', [locked.id]))
            .rowCount,
        ).toBe(0);
        await owner.query(`CREATE FUNCTION pause_audit_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(5); RETURN NEW; END $$;
          CREATE TRIGGER pause_audit_insert BEFORE INSERT ON security_audit_events FOR EACH ROW EXECUTE FUNCTION pause_audit_insert()`);
        const slow = event();
        await check(slow, 'Security audit statement canceled', 2400, 3800);
        expect(
          (await writer.query('SELECT id FROM security_audit_events WHERE id = $1', [slow.id]))
            .rowCount,
        ).toBe(0);
        await owner.query(
          'DROP TRIGGER pause_audit_insert ON security_audit_events; DROP FUNCTION pause_audit_insert()',
        );
        await writeUnknownTenantDenial(writer, event());
      } finally {
        await holder.query('ROLLBACK');
        holder.release();
        await writer.end();
      }
    });
  });

  it('upgrades off to local without waiting for a missing synchronous standby', async () => {
    await withAuditFixture(directory, async ({ pool, admin, schema, up }) => {
      await up();
      await admin.query("ALTER SYSTEM SET synchronous_standby_names = 'ghost'");
      await admin.query('SELECT pg_reload_conf()');
      const writer = new Pool({
        ...pool.options,
        password: pool.options.password,
        max: 1,
        connectionTimeoutMillis: 2000,
        options: `-c search_path=${schema},public -c synchronous_commit=off`,
      });
      try {
        // Wait for configuration reload without creating WAL or waiting for a standby.
        for (let i = 0; i < 50; i++) {
          if (
            (await admin.query('SHOW synchronous_standby_names')).rows[0]
              .synchronous_standby_names === 'ghost'
          )
            break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        expect(
          (await admin.query('SHOW synchronous_standby_names')).rows[0].synchronous_standby_names,
        ).toBe('ghost');
        const input = event();
        const start = Date.now();
        await writeUnknownTenantDenial(writer, input);
        expect(Date.now() - start).toBeLessThan(3000);
        expect(
          (await writer.query('SELECT id FROM security_audit_events WHERE id = $1', [input.id]))
            .rowCount,
        ).toBe(1);
        expect((await writer.query('SHOW synchronous_commit')).rows[0].synchronous_commit).toBe(
          'off',
        );
      } finally {
        await writer.end();
        await admin.query('ALTER SYSTEM RESET synchronous_standby_names');
        await admin.query('SELECT pg_reload_conf()');
      }
    });
  });
});

describe.skipIf(!enabled)('writer backend failure', () => {
  for (const signal of ['terminate', 'cancel'] as const) {
    it(`safely handles backend ${signal} with no child error handlers`, async () => {
      await withAuditFixture(directory, async ({ pool, owner, admin, schema, up }) => {
        await up();
        const holder = await owner.connect();
        const id = randomUUID();
        const child = fork(
          fileURLToPath(new URL('./support/security-audit-signal-child.ts', import.meta.url)),
          [],
          { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] },
        );
        let diagnostics = '';
        child.stderr?.on('data', (chunk: Buffer) => {
          diagnostics += chunk.toString();
        });
        const exit = once(child, 'exit');
        const messageOrExit = () =>
          Promise.race([
            once(child, 'message'),
            exit.then(([code]) => {
              throw new Error(`child exited ${code}: ${diagnostics}`);
            }),
          ]);
        try {
          await holder.query('BEGIN');
          await holder.query(
            `INSERT INTO "${schema}".security_audit_events (id, actor_status, action, scope, reason) VALUES ($1, 'unresolved', 'unknown', 'unknown', 'tenant_unresolved')`,
            [id],
          );
          const ready = messageOrExit();
          child.send({
            config: {
              ...pool.options,
              password: pool.options.password,
              options: `-c search_path=${schema},public`,
            },
            id,
          });
          const [msg] = (await ready) as [{ kind: string; pid: number }];
          expect(msg.kind).toBe('ready');
          const result = messageOrExit();
          child.send('go');
          let waiting = false;
          for (let i = 0; i < 100; i++) {
            const activity = await admin.query(
              'SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1',
              [msg.pid],
            );
            if (activity.rows[0]?.wait_event_type === 'Lock') {
              waiting = true;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          expect(waiting).toBe(true);
          const action = signal === 'terminate' ? 'pg_terminate_backend' : 'pg_cancel_backend';
          expect(
            (await admin.query(`SELECT ${action}($1) AS signaled`, [msg.pid])).rows[0].signaled,
          ).toBe(true);
          const [reply] = (await result) as [
            {
              message: string;
              poolAfter: { total: number; idle: number; waiting: number };
              visible: number;
              before: number;
              listeners: number;
            },
          ];
          expect(reply.message).toBe(
            signal === 'terminate'
              ? 'Security audit unavailable'
              : 'Security audit statement canceled',
          );
          expect(reply.poolAfter).toEqual(
            signal === 'terminate'
              ? { total: 0, idle: 0, waiting: 0 }
              : { total: 1, idle: 1, waiting: 0 },
          );
          expect(reply.visible).toBe(0);
          expect(reply.listeners).toBe(reply.before);
          const [code] = await exit;
          expect(code, diagnostics).toBe(0);
          await holder.query('ROLLBACK');
          expect(
            (
              await admin.query(`SELECT id FROM "${schema}".security_audit_events WHERE id = $1`, [
                id,
              ])
            ).rowCount,
          ).toBe(0);
        } finally {
          if (child.exitCode === null && child.signalCode === null) child.kill();
          await holder.query('ROLLBACK');
          holder.release();
        }
      });
    });
  }
});

it.each([
  ['55P03', 'Security audit lock timeout'],
  ['57014', 'Security audit statement canceled'],
  ['XX000', 'Security audit unavailable'],
])('sanitizes driver error %s without retaining nested causes', async (code, message) => {
  const privateError = Object.assign(
    new Error('private driver message', { cause: new Error('private nested credential') }),
    { code, detail: 'private driver detail' },
  );
  const fake = {
    options: { connectionTimeoutMillis: 2000 },
    connect: async () => ({
      ...fakeEvents,
      query: async (sql: string) => {
        if (sql.includes('ctr_security_role')) return { rows: [{ safe: true }] };
        if (sql.startsWith('INSERT')) throw privateError;
        return { rows: [] };
      },
      release: () => {},
    }),
  } as unknown as Pool;
  let caught: unknown;
  try {
    await writeUnknownTenantDenial(fake, event());
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Error);
  expect(caught).not.toBe(privateError);
  expect((caught as Error).message).toBe(message);
  expect((caught as Error).cause).toBeUndefined();
  expect(Object.keys(caught as Error)).toEqual([]);
  expect(String((caught as Error).stack)).not.toContain('private');
});

it('discards a client after rollback fails', async () => {
  const commands: string[] = [];
  let discarded: boolean | undefined;
  const fake = {
    options: { connectionTimeoutMillis: 2000 },
    connect: async () => ({
      ...fakeEvents,
      query: async (sql: string) => {
        commands.push(sql);
        if (sql.includes('ctr_security_role')) return { rows: [{ safe: true }] };
        if (sql.startsWith('INSERT'))
          throw Object.assign(new Error('private-message'), {
            code: '23514',
            detail: 'private-detail',
            schema: 'private-schema',
          });
        if (sql === 'ROLLBACK') throw new Error('rollback failed');
        return { rows: [] };
      },
      release: (value: boolean) => {
        discarded = value;
      },
    }),
  } as unknown as Pool;
  let caught: unknown;
  try {
    await writeUnknownTenantDenial(fake, event());
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Error);
  expect((caught as Error).message).toBe('Security audit unavailable');
  expect(Object.keys(caught as Error)).toEqual([]);
  expect((caught as Error).cause).toBeUndefined();
  expect(commands[0]).toContain('ctr_security_role');
  expect(commands[1]).toBe('BEGIN ISOLATION LEVEL READ COMMITTED');
  expect(commands.at(-1)).toBe('ROLLBACK');
  expect(discarded).toBe(true);
});

it('discards a timed-out client once and retains its guard until end', async () => {
  const commands: string[] = [];
  const releases: boolean[] = [];
  const client = Object.assign(new EventEmitter(), {
    query: (sql: string) => {
      commands.push(sql);
      return new Promise(() => {});
    },
    release: (value: boolean) => {
      releases.push(value);
    },
  });
  const external = () => {};
  client.on('error', external);
  const fake = {
    options: { connectionTimeoutMillis: 2000 },
    connect: async () => client,
  } as unknown as Pool;
  await expect(writeUnknownTenantDenial(fake, event())).rejects.toThrow(
    'Security audit unavailable',
  );
  expect(commands).toHaveLength(1);
  expect(commands[0]).toContain('ctr_security_role');
  expect(releases).toEqual([true]);
  expect(client.listenerCount('error')).toBe(2);
  client.emit('error', new Error('disconnect after discard'));
  client.emit('end');
  expect(client.listeners('error')).toEqual([external]);
  expect(client.listenerCount('end')).toBe(0);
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
  const late = Object.assign(new EventEmitter(), {
    release: (value: boolean) => {
      discarded = value;
    },
  });
  deliver(late);
  await new Promise((resolve) => setImmediate(resolve));
  expect(discarded).toBe(true);
  expect(late.listenerCount('error')).toBe(1);
  late.emit('error', new Error('late teardown'));
  late.emit('end');
  expect(late.listenerCount('error')).toBe(0);
  expect(late.listenerCount('end')).toBe(0);
});

it('bounds the documented operation count on success and failed commit', async () => {
  for (const failCommit of [false, true]) {
    const commands: string[] = [];
    const fake = {
      options: { connectionTimeoutMillis: 2000 },
      connect: async () => ({
        ...fakeEvents,
        query: async (sql: string) => {
          commands.push(sql);
          if (failCommit && sql === 'COMMIT') throw new Error('private commit failure');
          return {
            rows: sql.includes('ctr_security_role')
              ? [{ safe: true }]
              : sql.includes('AS matches')
                ? [{ matches: true }]
                : [],
          };
        },
        release: () => {},
      }),
    } as unknown as Pool;
    if (failCommit) {
      await expect(writeUnknownTenantDenial(fake, event())).rejects.toThrow(
        'Security audit unavailable',
      );
      expect(commands).toHaveLength(9);
      expect(commands.at(-1)).toBe('ROLLBACK');
    } else {
      await writeUnknownTenantDenial(fake, event());
      expect(commands).toHaveLength(8);
      expect(commands.at(-1)).toBe('COMMIT');
    }
  }
});

it('sanitizes a synchronous connection failure', async () => {
  const fake = {
    options: { connectionTimeoutMillis: 2000 },
    connect: () => {
      throw Object.assign(new Error('private connection data'), { detail: 'private detail' });
    },
  } as unknown as Pool;
  let caught: unknown;
  try {
    await writeUnknownTenantDenial(fake, event());
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Error);
  expect((caught as Error).message).toBe('Security audit unavailable');
  expect(Object.keys(caught as Error)).toEqual([]);
  expect((caught as Error).cause).toBeUndefined();
});

it('accepts workflow validation denials in the security audit adapter', async () => {
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('ctr_security_role')) return { rows: [{ safe: true }] };
    if (sql.includes('AS matches')) return { rows: [{ matches: true }] };
    return { rows: [] };
  });
  const fake = {
    options: { connectionTimeoutMillis: 2000 },
    connect: async () => ({ ...fakeEvents, query, release: () => {} }),
  } as unknown as Pool;
  await writeUnknownTenantDenial(fake, {
    ...event(),
    action: 'workflow_validate',
    scope: 'tenant',
  });
  expect(query).toHaveBeenCalledWith(
    expect.stringContaining('INSERT INTO security_audit_events'),
    expect.arrayContaining(['workflow_validate']),
  );
});
