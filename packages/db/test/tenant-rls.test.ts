import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/migrations.js';
import {
  openTenantDatabase,
  type TenantDatabase,
  type TenantQueries,
} from '../src/tenant-database.js';
import { startDisposablePostgres, type DisposablePostgres } from './support/disposable-postgres.js';
import { withMigrationFixture } from './support/migration-fixture.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const migrations = fileURLToPath(new URL('../migrations/', import.meta.url));
const a = randomUUID();
const b = randomUUID();
const orgA = randomUUID();
const orgB = randomUUID();

describe.skipIf(!enabled)('tenant row-level security with real service roles', () => {
  let fixture: DisposablePostgres;
  let raw: Pool;
  let database: TenantDatabase;
  let schema: string;
  const password = randomUUID();

  function connectionString(user = 'tenant_service', secret: string = password): string {
    const url = new URL('postgresql://localhost/postgres');
    url.username = user;
    url.password = secret;
    url.searchParams.set('host', String(fixture.worker.options.host));
    url.searchParams.set('port', String(fixture.worker.options.port));
    return url.toString();
  }

  async function scoped<T>(tenant: string, use: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await raw.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
      return await use(client);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  beforeAll(async () => {
    fixture = await startDisposablePostgres();
    schema = fixture.schema;
    await runMigrations(fixture.worker, { directory: migrations, schema });
    await fixture.admin.query(`CREATE ROLE tenant_service LOGIN PASSWORD '${password}'`);
    await fixture.admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO tenant_service`);
    const tables = await fixture.admin.query<{ relname: string }>(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = $1 AND c.relkind = 'r' AND (c.relname = 'tenants' OR EXISTS
         (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped))`,
      [schema],
    );
    for (const table of tables.rows) {
      await fixture.admin.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON "${schema}"."${table.relname}" TO tenant_service`,
      );
    }
    await fixture.admin.query(
      `INSERT INTO "${schema}".tenants (id,slug,name) VALUES ($1,'tenant-a','A'),($2,'tenant-b','B')`,
      [a, b],
    );
    await fixture.admin.query(
      `INSERT INTO "${schema}".organizations (id,tenant_id,github_org_id,login) VALUES ($1,$2,101,'org-a'),($3,$4,102,'org-b')`,
      [orgA, a, orgB, b],
    );
    raw = new Pool({
      connectionString: connectionString(),
      max: 1,
      options: `-c search_path=${schema},public`,
    });
    database = openTenantDatabase({
      connectionString: connectionString(),
      schema,
      maxConnections: 1,
    });
  }, 30_000);

  afterAll(async () => {
    await Promise.all([raw?.end(), database?.close()]);
    await fixture?.close();
  });

  it('isolates optional observer failures and classifies an owned held checkout', async () => {
    const events: Array<{ stage: string; outcome: string; durationMs: number }> = [];
    const instrumented = openTenantDatabase({
      connectionString: connectionString(),
      schema,
      maxConnections: 1,
      transactionTimeoutMs: 10_000,
      onIngressDatabaseEvent: (event) => {
        events.push(event);
        if (event.stage === 'tenant_transaction')
          return Promise.reject(new Error('synthetic observer failure'));
        throw new Error('synthetic observer failure');
      },
    });
    let release!: () => void;
    let entered!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const first = instrumented.transaction(a, async () => {
      entered();
      await held;
      return 17;
    });
    try {
      await ready;
      await expect(
        instrumented.transaction(a, async () => 18, AbortSignal.timeout(2000)),
      ).rejects.toMatchObject({ reason: 'unavailable' });
      release();
      await expect(first).resolves.toBe(17);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(
        events.some(
          (event) =>
            event.stage === 'tenant_checkout' &&
            event.outcome === 'unavailable' &&
            event.durationMs >= 1900,
        ),
      ).toBe(true);
      expect(
        events.some((event) => event.stage === 'tenant_transaction' && event.outcome === 'ok'),
      ).toBe(true);
      expect(Object.keys(events[0]!).sort()).toEqual(['durationMs', 'outcome', 'stage']);
      // Existing uninstrumented database is the control.
      await expect(database.transaction(a, async () => 19)).resolves.toBe(19);
    } finally {
      release();
      await first.catch(() => {});
      await instrumented.close();
    }
  }, 15_000);

  it('filters every unqualified read to the transaction tenant, including the root', async () => {
    await scoped(a, async (client) => {
      expect((await client.query('SELECT id FROM tenants')).rows).toEqual([{ id: a }]);
      expect((await client.query('SELECT id FROM organizations')).rows).toEqual([{ id: orgA }]);
    });
    await scoped(b, async (client) => {
      expect((await client.query('SELECT id FROM tenants')).rows).toEqual([{ id: b }]);
      expect((await client.query('SELECT id FROM organizations')).rows).toEqual([{ id: orgB }]);
    });
  });

  it('rejects missing and malformed tenant context without returning data', async () => {
    await expect(raw.query('SELECT * FROM tenants')).rejects.toMatchObject({ code: '42501' });
    await expect(
      scoped('not-a-tenant', (client) => client.query('SELECT * FROM organizations')),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(database.transaction('not-a-tenant', async () => undefined)).rejects.toMatchObject(
      { reason: 'invalid_tenant' },
    );
  });

  it('enforces checks on inserts, updates, deletes and cross-tenant references', async () => {
    await expect(
      scoped(a, (client) =>
        client.query(
          "INSERT INTO organizations (tenant_id,github_org_id,login) VALUES ($1,103,'wrong')",
          [b],
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      scoped(a, (client) =>
        client.query('UPDATE organizations SET tenant_id = $1 WHERE id = $2', [b, orgA]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await scoped(a, async (client) => {
      expect(
        (await client.query("UPDATE organizations SET login = 'hidden' WHERE id = $1", [orgB]))
          .rowCount,
      ).toBe(0);
      expect((await client.query('DELETE FROM organizations WHERE id = $1', [orgB])).rowCount).toBe(
        0,
      );
      expect(
        (
          await client.query(
            "INSERT INTO organizations (tenant_id,github_org_id,login) VALUES ($1,103,'own')",
            [a],
          )
        ).rowCount,
      ).toBe(1);
    });
    await expect(
      scoped(a, (client) =>
        client.query(
          "INSERT INTO members (tenant_id,organization_id,github_user_id,login) VALUES ($1,$2,1001,'foreign')",
          [a, orgB],
        ),
      ),
    ).rejects.toMatchObject({ code: '23503' });
    expect(
      (
        await fixture.admin.query(`SELECT login FROM "${schema}".organizations WHERE id = $1`, [
          orgB,
        ])
      ).rows[0]?.login,
    ).toBe('org-b');
  });

  it('forces the non-superuser table owner through RLS too', async () => {
    await expect(fixture.worker.query(`SELECT * FROM "${schema}".tenants`)).rejects.toMatchObject({
      code: '42501',
    });
    const client = await fixture.worker.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [a]);
      expect((await client.query(`SELECT id FROM "${schema}".tenants`)).rows).toEqual([{ id: a }]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('does not let a broader permissive policy override the restrictive tenant guard', async () => {
    await fixture.admin.query(
      `CREATE POLICY accidental_broad_access ON "${schema}".organizations USING (true) WITH CHECK (true)`,
    );
    try {
      await scoped(a, async (client) =>
        expect((await client.query('SELECT id FROM organizations')).rows).toEqual([{ id: orgA }]),
      );
    } finally {
      await fixture.admin.query(`DROP POLICY accidental_broad_access ON "${schema}".organizations`);
    }
  });

  it('covers every tenant table and refuses a future table without RLS', async () => {
    const result = await fixture.admin.query<{ relname: string; safe: boolean }>(
      `SELECT c.relname, c.relrowsecurity AND c.relforcerowsecurity AND
        (SELECT count(*) = 2 FROM pg_policy p WHERE p.polrelid=c.oid AND p.polname IN ('ctr_tenant_guard','ctr_tenant_access')) AS safe
       FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname=$1 AND c.relkind='r' AND (c.relname='tenants' OR EXISTS
         (SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='tenant_id' AND NOT a.attisdropped))`,
      [schema],
    );
    expect(result.rows.length).toBeGreaterThan(30);
    expect(result.rows.every((row) => row.safe)).toBe(true);
    await fixture.admin.query(`CREATE TABLE "${schema}".future_tenant_table (tenant_id uuid)`);
    try {
      await expect(database.transaction(a, async () => undefined)).rejects.toMatchObject({
        reason: 'unsafe_role',
      });
    } finally {
      await fixture.admin.query(`DROP TABLE "${schema}".future_tenant_table`);
    }
  });

  it('binds and clears tenant state across pooled requests and rollback', async () => {
    expect(
      await database.transaction(a, async (q) => (await q.query('SELECT id FROM tenants')).rows),
    ).toEqual([{ id: a }]);
    await expect(
      database.transaction(a, async (q) => {
        await q.query('SELECT 1');
        throw new Error('private diagnostic');
      }),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    expect(
      await database.transaction(b, async (q) => (await q.query('SELECT id FROM tenants')).rows),
    ).toEqual([{ id: b }]);
  });

  it('does not report a rolled-back transaction as committed after a caught SQL error', async () => {
    const id = randomUUID();
    await expect(
      database.transaction(a, async (q) => {
        await q.query(
          "INSERT INTO organizations (id,tenant_id,github_org_id,login) VALUES ($1,$2,991,'rolled-back')",
          [id, a],
        );
        try {
          await q.query('SELECT 1 / 0');
        } catch {
          // Application code can catch an error without repairing the transaction.
        }
        return 'must-not-be-returned';
      }),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    expect(
      (await fixture.admin.query(`SELECT id FROM "${schema}".organizations WHERE id=$1`, [id]))
        .rowCount,
    ).toBe(0);
  });

  it('sanitizes connection acquisition failures without retaining credentials or driver causes', async () => {
    const bad = new URL(connectionString('missing_PRIVATE_USER', 'PRIVATE_PASSWORD'));
    bad.pathname = '/missing_PRIVATE_DATABASE';
    const unavailable = openTenantDatabase({ connectionString: bad.toString(), schema });
    try {
      const error: unknown = await unavailable
        .transaction(a, async () => undefined)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect(error).toMatchObject({ name: 'TenantDatabaseError', reason: 'unavailable' });
      expect(String(error)).not.toContain('PRIVATE');
      expect(error).not.toHaveProperty('cause');
    } finally {
      await unavailable.close();
    }
  });

  it('rejects retained queries and serializes concurrent tenants on a reused connection', async () => {
    let retained: TenantQueries | undefined;
    await database.transaction(a, async (q) => {
      retained = q;
      await q.query('SELECT 1');
    });
    await expect(retained?.query('SELECT * FROM tenants')).rejects.toMatchObject({
      reason: 'unavailable',
    });
    const identities = Array.from({ length: 12 }, (_, i) => (i % 2 ? a : b));
    const results = await Promise.all(
      identities.map((tenant) =>
        database.transaction(tenant, async (q) => (await q.query('SELECT id FROM tenants')).rows),
      ),
    );
    expect(results).toEqual(identities.map((id) => [{ id }]));
  });

  it('does not acknowledge commits with asynchronous local durability', async () => {
    const configured = new URL(connectionString());
    configured.searchParams.set('options', '-c synchronous_commit=off');
    const durable = openTenantDatabase({ connectionString: configured.toString(), schema });
    try {
      expect(
        await durable.transaction(
          a,
          async (q) =>
            (await q.query<{ synchronous_commit: string }>('SHOW synchronous_commit')).rows[0]
              ?.synchronous_commit,
        ),
      ).toBe('local');
    } finally {
      await durable.close();
    }
  });

  it('does not accumulate connection guards across repeated pool reuse', async () => {
    const warnings: Error[] = [];
    const listener = (warning: Error) => {
      if (warning.name === 'MaxListenersExceededWarning') warnings.push(warning);
    };
    process.on('warning', listener);
    try {
      const pids = new Set<number>();
      for (let i = 0; i < 24; i++) {
        await database.transaction(a, async (q) => {
          pids.add((await q.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid);
        });
      }
      await new Promise((resolve) => setImmediate(resolve));
      expect(pids.size).toBe(1);
      expect(warnings).toEqual([]);
    } finally {
      process.removeListener('warning', listener);
    }
  });

  it('places temporary objects last and discards session poisoning before reuse', async () => {
    await database.transaction(a, async (q) => {
      await q.query('CREATE TEMP TABLE tenants (id uuid)');
      await q.query('INSERT INTO pg_temp.tenants VALUES ($1)', [b]);
      expect((await q.query('SELECT id FROM tenants')).rows).toEqual([{ id: a }]);
      await q.query(
        "SELECT set_config('app.tenant_id',$1,false), set_config('search_path','pg_temp',false)",
        [b],
      );
    });
    await database.transaction(a, async (q) => {
      expect((await q.query('SELECT id FROM tenants')).rows).toEqual([{ id: a }]);
      expect(
        (await q.query("SELECT to_regclass('pg_temp.tenants') AS name")).rows[0]?.name,
      ).toBeNull();
    });
  });

  it('rejects privileged, owner and role-escalating connections', async () => {
    for (const config of [fixture.admin.options, fixture.worker.options]) {
      const unsafe = openTenantDatabase({
        connectionString: connectionString(String(config.user), String(config.password)),
        schema,
      });
      try {
        await expect(unsafe.transaction(a, async () => undefined)).rejects.toMatchObject({
          reason: 'unsafe_role',
        });
      } finally {
        await unsafe.close();
      }
    }
    await fixture.admin.query('CREATE ROLE extra_role; GRANT extra_role TO tenant_service');
    try {
      await expect(database.transaction(a, async () => undefined)).rejects.toMatchObject({
        reason: 'unsafe_role',
      });
    } finally {
      await fixture.admin.query('REVOKE extra_role FROM tenant_service; DROP ROLE extra_role');
    }
    await fixture.admin.query('ALTER ROLE tenant_service BYPASSRLS');
    try {
      await expect(database.transaction(a, async () => undefined)).rejects.toMatchObject({
        reason: 'unsafe_role',
      });
    } finally {
      await fixture.admin.query('ALTER ROLE tenant_service NOBYPASSRLS');
    }
  });

  it('rejects truncate, schema creation, global audit access and privileged functions', async () => {
    for (const [grant, revoke] of [
      [
        `GRANT TRUNCATE ON "${schema}".tenants TO tenant_service`,
        `REVOKE TRUNCATE ON "${schema}".tenants FROM tenant_service`,
      ],
      [
        `GRANT CREATE ON SCHEMA "${schema}" TO tenant_service`,
        `REVOKE CREATE ON SCHEMA "${schema}" FROM tenant_service`,
      ],
      [
        `GRANT SELECT ON "${schema}".security_audit_events TO tenant_service`,
        `REVOKE SELECT ON "${schema}".security_audit_events FROM tenant_service`,
      ],
    ] as const) {
      await fixture.admin.query(grant);
      try {
        await expect(database.transaction(a, async () => undefined)).rejects.toMatchObject({
          reason: 'unsafe_role',
        });
      } finally {
        await fixture.admin.query(revoke);
      }
    }
    await fixture.admin.query(
      `CREATE FUNCTION "${schema}".privileged() RETURNS int LANGUAGE sql SECURITY DEFINER AS 'SELECT 1'`,
    );
    try {
      await expect(database.transaction(a, async () => undefined)).rejects.toMatchObject({
        reason: 'unsafe_role',
      });
    } finally {
      await fixture.admin.query(`DROP FUNCTION "${schema}".privileged()`);
    }
    await expect(raw.query('TRUNCATE tenants')).rejects.toMatchObject({ code: '42501' });
  });

  it('rejects owner-executed views and materialized views that could bypass row policies', async () => {
    for (const kind of ['VIEW', 'MATERIALIZED VIEW'] as const) {
      await fixture.admin.query(
        `CREATE ${kind} "${schema}".unsafe_projection AS SELECT id FROM "${schema}".tenants`,
      );
      await fixture.admin.query(`GRANT SELECT ON "${schema}".unsafe_projection TO tenant_service`);
      try {
        // A plain service query can see both tenants through the privileged owner.
        expect((await raw.query('SELECT id FROM unsafe_projection')).rowCount).toBe(2);
        await expect(database.transaction(a, async () => undefined)).rejects.toMatchObject({
          reason: 'unsafe_role',
        });
      } finally {
        await fixture.admin.query(`DROP ${kind} "${schema}".unsafe_projection`);
      }
    }
  });

  it('rejects column-only view and global-audit privileges', async () => {
    await fixture.admin.query(
      `CREATE VIEW "${schema}".column_leak AS SELECT id FROM "${schema}".tenants`,
    );
    try {
      await fixture.admin.query(`GRANT SELECT (id) ON "${schema}".column_leak TO tenant_service`);
      expect((await raw.query('SELECT id FROM column_leak')).rowCount).toBe(2);
      await expect(database.transaction(a, async () => undefined)).rejects.toMatchObject({
        reason: 'unsafe_role',
      });
    } finally {
      await fixture.admin.query(`DROP VIEW "${schema}".column_leak`);
    }
    await fixture.admin.query(
      `GRANT SELECT (id) ON "${schema}".security_audit_events TO tenant_service`,
    );
    try {
      await expect(database.transaction(a, async () => undefined)).rejects.toMatchObject({
        reason: 'unsafe_role',
      });
    } finally {
      await fixture.admin.query(
        `REVOKE SELECT (id) ON "${schema}".security_audit_events FROM tenant_service`,
      );
    }
  });

  it('rejects a privileged projection or function in another accessible schema', async () => {
    const projectionSchema = 'rls_projection';
    await fixture.admin.query(
      `CREATE SCHEMA ${projectionSchema}; GRANT USAGE ON SCHEMA ${projectionSchema} TO tenant_service`,
    );
    try {
      await fixture.admin.query(
        `CREATE VIEW ${projectionSchema}.leak AS SELECT id FROM "${schema}".tenants; GRANT SELECT ON ${projectionSchema}.leak TO tenant_service`,
      );
      await expect(database.transaction(a, async () => undefined)).rejects.toMatchObject({
        reason: 'unsafe_role',
      });
      await fixture.admin.query(`DROP VIEW ${projectionSchema}.leak`);
      await fixture.admin.query(
        `CREATE FUNCTION ${projectionSchema}.leak() RETURNS SETOF uuid LANGUAGE sql SECURITY DEFINER AS 'SELECT id FROM "${schema}".tenants'`,
      );
      await expect(database.transaction(a, async () => undefined)).rejects.toMatchObject({
        reason: 'unsafe_role',
      });
    } finally {
      await fixture.admin.query(`DROP SCHEMA ${projectionSchema} CASCADE`);
    }
  });

  it('rejects table and column grants to data outside its configured schema', async () => {
    const other = 'unprotected_archive';
    await fixture.admin.query(
      `CREATE SCHEMA ${other}; GRANT USAGE ON SCHEMA ${other} TO tenant_service`,
    );
    try {
      for (const name of ['tenant_data', 'security_audit_events', 'unclassified_data']) {
        const column = name === 'unclassified_data' ? 'id' : 'tenant_id';
        await fixture.admin.query(`CREATE TABLE ${other}.${name} (${column} uuid, secret text)`);
        await fixture.admin.query(
          `INSERT INTO ${other}.${name} VALUES ($1,'tenant-a'),($2,'tenant-b')`,
          [a, b],
        );
        for (const privilege of ['SELECT', 'SELECT (secret)']) {
          await fixture.admin.query(`GRANT ${privilege} ON ${other}.${name} TO tenant_service`);
          try {
            expect((await raw.query(`SELECT secret FROM ${other}.${name}`)).rowCount).toBe(2);
            await expect(
              database.transaction(a, async (q) => q.query(`SELECT secret FROM ${other}.${name}`)),
            ).rejects.toMatchObject({ reason: 'unsafe_role' });
          } finally {
            await fixture.admin.query(
              `REVOKE ${privilege} ON ${other}.${name} FROM tenant_service`,
            );
          }
        }
      }
    } finally {
      await fixture.admin.query(`DROP SCHEMA ${other} CASCADE`);
    }
  });

  it('cannot see or create the unassigned payment ingestion rows', async () => {
    const id = randomUUID();
    await fixture.admin.query(
      `INSERT INTO "${schema}".payment_provider_events (id,provider,provider_event_id,event_type,payload) VALUES ($1,'stripe',$2,'example','{}')`,
      [id, id],
    );
    await scoped(a, async (client) =>
      expect(
        (await client.query('SELECT id FROM payment_provider_events WHERE id=$1', [id])).rowCount,
      ).toBe(0),
    );
    await expect(
      scoped(a, (client) =>
        client.query(
          "INSERT INTO payment_provider_events (provider,provider_event_id,event_type,payload) VALUES ('stripe',$1,'example','{}')",
          [randomUUID()],
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('rolls back work when cancellation arrives during a server query', async () => {
    const id = randomUUID();
    const controller = new AbortController();
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const running = database.transaction(
      a,
      async (q) => {
        await q.query(
          "INSERT INTO organizations (id,tenant_id,github_org_id,login) VALUES ($1,$2,999,'canceled')",
          [id, a],
        );
        started();
        await q.query('SELECT pg_sleep(0.2)');
      },
      controller.signal,
    );
    await ready;
    controller.abort();
    await expect(running).rejects.toMatchObject({ reason: 'unavailable' });
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(
      (await fixture.admin.query(`SELECT id FROM "${schema}".organizations WHERE id=$1`, [id]))
        .rowCount,
    ).toBe(0);
  });

  it('bounds cancellation and deadline failures without committing queued work', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      database.transaction(a, async () => undefined, controller.signal),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    const bounded = openTenantDatabase({
      connectionString: connectionString(),
      schema,
      transactionTimeoutMs: 100,
    });
    try {
      await expect(
        bounded.transaction(a, (q) => q.query('SELECT pg_sleep(1)')),
      ).rejects.toMatchObject({ reason: 'unavailable' });
    } finally {
      await bounded.close();
    }
    expect(
      await database.transaction(b, async (q) => (await q.query('SELECT id FROM tenants')).rows),
    ).toEqual([{ id: b }]);
  });
});

describe.skipIf(!enabled)('RLS migration rollback inspection', () => {
  it('detects hidden data and restores FORCE after a refused rollback', async () => {
    await withMigrationFixture(migrations, async (fixture) => {
      await fixture.up();
      await fixture.admin.query(
        `INSERT INTO "${fixture.schema}".tenants (id,slug,name) VALUES ($1,'hidden-tenant','Hidden')`,
        [randomUUID()],
      );
      await expect(
        fixture.pool.query(`SELECT * FROM "${fixture.schema}".tenants`),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(fixture.down(1)).rejects.toThrow('contains data');
      const flag = await fixture.admin.query(
        "SELECT relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relname='tenants'",
        [fixture.schema],
      );
      expect(flag.rows[0]?.relforcerowsecurity).toBe(true);
      await fixture.admin.query(`DELETE FROM "${fixture.schema}".tenants`);
      const before = await fixture.catalog();
      await fixture.down(1);
      await fixture.up();
      expect(await fixture.catalog()).toBe(before);
    });
  });
});
