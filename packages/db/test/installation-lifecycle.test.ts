import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Pool, type PoolClient, type QueryResult } from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openInstallationControlDatabase } from '../src/installation-lifecycle.js';
import { startInstallationLifecycleFixture } from './support/installation-lifecycle-fixture.js';

const enabled =
  process.env['DB_TESTS_REQUIRED'] === '1' || process.env['CTR_FIXTURE_TESTS'] === '1';

describe('installation control options', () => {
  it('rejects unbounded or untrusted construction options without acquisition', () => {
    for (const options of [
      null,
      {},
      { connectionString: 'not-a-private-DSN' },
      { connectionString: 'https://control:PRIVATE@example.invalid/db' },
      { connectionString: 'postgresql://localhost/db', schema: 'public,evil' },
      { connectionString: 'postgresql://localhost/db', maxConnections: 3 },
      { connectionString: 'postgresql://localhost/db', transactionTimeoutMs: 30001 },
    ])
      expect(() => openInstallationControlDatabase(options as never)).toThrow(
        'Installation control database invalid_options',
      );
    const options = Object.defineProperty({}, 'connectionString', {
      get() {
        throw new Error('PRIVATE DSN GETTER');
      },
    });
    expect(() => openInstallationControlDatabase(options as never)).toThrow(
      'Installation control database invalid_options',
    );
  });
  it('rejects malformed input and pre-cancellation with fixed errors', async () => {
    const store = openInstallationControlDatabase({
      connectionString: 'postgresql://control@localhost:1/postgres',
    });
    try {
      expect(() =>
        store.apply({
          deliveryId: 'bad',
          expectedRevision: '0',
          expectedBinding: {} as never,
          observation: {} as never,
        }),
      ).toThrow('Installation control database invalid_input');
      const abort = new AbortController();
      abort.abort();
      await expect(store.read(abort.signal)).rejects.toMatchObject({ reason: 'unavailable' });
    } finally {
      await store.close();
    }
  });
});

describe.skipIf(!enabled)('installation control with actual restricted PostgreSQL login', () => {
  let fixture: Awaited<ReturnType<typeof startInstallationLifecycleFixture>>;
  // Each test owns a fresh disposable cluster. Durable suppression and lifecycle
  // evidence are never cleared through cascading table operations.
  beforeEach(async () => {
    fixture = await startInstallationLifecycleFixture();
  }, 30_000);
  afterEach(async () => {
    await fixture?.close();
  }, 30_000);
  async function active() {
    const store = fixture.store();
    const expectedBinding = await store.read();
    await store.apply({
      deliveryId: randomUUID(),
      expectedRevision: expectedBinding.revision,
      expectedBinding,
      observation: fixture.observation(),
    });
    return store;
  }

  it('resolves its login-bound scope without any caller tenant selector or table read', async () => {
    const read = await fixture.store().read();
    expect(read).toMatchObject({
      tenantId: fixture.tenantId,
      organizationId: fixture.organizationId,
      installationId: fixture.installationId,
      organizationGithubId: '42',
      githubInstallationId: '101',
      githubAppId: '201',
      app: 'review',
      revision: '0',
      state: 'active',
    });
    await expect(
      fixture.raw.query(`SELECT * FROM "${fixture.schema}".installations`),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      fixture.raw.query(
        `SELECT routing_tenant FROM "${fixture.schema}".installation_control_grants`,
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });
  it('applies current metadata and converges equal delivery retries even after reading the new revision', async () => {
    const store = fixture.store();
    const expectedBinding = await store.read();
    const observation = fixture.observation();
    const deliveryId = randomUUID();
    const result = await store.apply({
      deliveryId,
      expectedRevision: expectedBinding.revision,
      expectedBinding,
      observation,
    });
    expect(result).toEqual({ status: 'applied', revision: '1', state: 'active' });
    const nextBinding = await store.read();
    expect(
      await store.apply({
        deliveryId,
        expectedRevision: nextBinding.revision,
        expectedBinding: nextBinding,
        observation,
      }),
    ).toEqual({ status: 'replayed', revision: '1', state: 'active' });
    const receipts = await fixture.admin.query(
      `SELECT observation_sha256,revision FROM "${fixture.schema}".installation_lifecycle_receipts WHERE delivery_id=$1`,
      [deliveryId],
    );
    expect(receipts.rows).toHaveLength(1);
    expect(receipts.rows[0]?.observation_sha256).toMatch(/^[a-f0-9]{64}$/);
    const bindings = await fixture.admin.query(
      `SELECT b.app_namespace,r.github_repo_id::text FROM "${fixture.schema}".repository_installation_bindings b JOIN "${fixture.schema}".repositories r ON r.id=b.repository_id`,
    );
    expect(bindings.rows).toEqual([{ app_namespace: 'review', github_repo_id: '301' }]);
    await expect(
      store.apply({
        deliveryId,
        expectedRevision: nextBinding.revision,
        expectedBinding: nextBinding,
        observation: fixture.observation({ repositories: [] }),
      }),
    ).rejects.toMatchObject({ reason: 'unavailable' });
  });
  it('does not report applied when PostgreSQL COMMIT actually responds ROLLBACK', async () => {
    const store = fixture.store();
    const expectedBinding = await store.read();
    const deliveryId = randomUUID();
    const prototype = Pool.prototype as unknown as { connect(): Promise<PoolClient> };
    const originalConnect = prototype.connect;
    const queries = new Map<PoolClient, PoolClient['query']>();
    let injected = false;
    const spy = vi.spyOn(prototype, 'connect').mockImplementation(async function (this: Pool) {
      const client = await originalConnect.call(this);
      const query = client.query;
      const execute = query.bind(client) as (
        sql: string,
        values?: unknown[],
      ) => Promise<QueryResult>;
      queries.set(client, query);
      client.query = (async (sql: string, values?: unknown[]) => {
        if (sql === 'COMMIT' && !injected) {
          injected = true;
          try {
            await execute('SELECT 1 / 0');
          } catch {
            /* Leave actual transaction aborted after all application writes. */
          }
        }
        return execute(sql, values);
      }) as PoolClient['query'];
      return client;
    });
    try {
      await expect(
        store.apply({
          deliveryId,
          expectedRevision: expectedBinding.revision,
          expectedBinding,
          observation: fixture.observation(),
        }),
      ).rejects.toMatchObject({ reason: 'unavailable' });
    } finally {
      spy.mockRestore();
      for (const [client, query] of queries) client.query = query;
    }
    expect(injected).toBe(true);
    const receipts = await fixture.admin.query(
      `SELECT 1 FROM "${fixture.schema}".installation_lifecycle_receipts WHERE delivery_id=$1`,
      [deliveryId],
    );
    expect(receipts.rows).toHaveLength(0);
    expect((await store.read()).revision).toBe('0');
  });
  it('refuses a stale fresh delivery and a captured scope retarget without mutating receipts', async () => {
    const store = fixture.store();
    const staleBinding = await store.read();
    await store.apply({
      deliveryId: randomUUID(),
      expectedRevision: staleBinding.revision,
      expectedBinding: staleBinding,
      observation: fixture.observation(),
    });
    await expect(
      store.apply({
        deliveryId: randomUUID(),
        expectedRevision: staleBinding.revision,
        expectedBinding: staleBinding,
        observation: fixture.observation(),
      }),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    const expectedBinding = await store.read();
    await expect(
      store.apply({
        deliveryId: randomUUID(),
        expectedRevision: expectedBinding.revision,
        expectedBinding: { ...expectedBinding, tenantId: fixture.otherTenantId },
        observation: fixture.observation(),
      }),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    const count = await fixture.admin.query(
      `SELECT count(*)::int AS count FROM "${fixture.schema}".installation_lifecycle_receipts`,
    );
    expect(count.rows[0]?.count).toBe(1);
  });
  it('keeps the other App binding for the same repository and numeric installation identity', async () => {
    await active();
    const planner = randomUUID();
    await fixture.admin.query(
      `INSERT INTO "${fixture.schema}".installations(id,tenant_id,organization_id,github_installation_id,app_slug,app_namespace,github_app_id) VALUES($1,$2,$3,101,'planner','planner',202)`,
      [planner, fixture.tenantId, fixture.organizationId],
    );
    await fixture.admin.query(
      `INSERT INTO "${fixture.schema}".repository_installation_bindings(tenant_id,repository_id,installation_id,organization_id,app_namespace,github_app_id) SELECT tenant_id,id,$1,organization_id,'planner',202 FROM "${fixture.schema}".repositories WHERE tenant_id=$2 AND github_repo_id=301`,
      [planner, fixture.tenantId],
    );
    const rows = await fixture.admin.query(
      `SELECT app_namespace FROM "${fixture.schema}".repository_installation_bindings ORDER BY app_namespace`,
    );
    expect(rows.rows).toEqual([{ app_namespace: 'planner' }, { app_namespace: 'review' }]);
  });
  it('rejects runtime column grants and does not silently use a broader credential', async () => {
    await fixture.admin.query(
      `GRANT SELECT(routing_tenant) ON "${fixture.schema}".installation_control_grants TO ${fixture.role}`,
    );
    try {
      await expect(fixture.store().read()).rejects.toMatchObject({ reason: 'unsafe_role' });
    } finally {
      await fixture.admin.query(
        `REVOKE SELECT(routing_tenant) ON "${fixture.schema}".installation_control_grants FROM ${fixture.role}`,
      );
    }
  });
  it('rejects inherited authority and schema CREATE without loosening provisioning', async () => {
    await fixture.admin.query('CREATE ROLE installation_extra NOLOGIN');
    await fixture.admin.query(`GRANT installation_extra TO ${fixture.role}`);
    try {
      await expect(fixture.store().read()).rejects.toMatchObject({ reason: 'unsafe_role' });
    } finally {
      await fixture.admin.query(`REVOKE installation_extra FROM ${fixture.role}`);
    }
    await fixture.admin.query(`GRANT CREATE ON SCHEMA "${fixture.schema}" TO ${fixture.role}`);
    try {
      await expect(fixture.store().read()).rejects.toMatchObject({ reason: 'unsafe_role' });
    } finally {
      await fixture.admin.query(`REVOKE CREATE ON SCHEMA "${fixture.schema}" FROM ${fixture.role}`);
    }
  });
  it('rejects extra executable definer capabilities and caller-selected unrelated schema', async () => {
    await fixture.admin.query(
      `CREATE FUNCTION "${fixture.schema}".installation_unrelated() RETURNS integer LANGUAGE SQL SECURITY DEFINER AS 'SELECT 1'`,
    );
    try {
      await expect(fixture.store().read()).rejects.toMatchObject({ reason: 'unsafe_role' });
    } finally {
      await fixture.admin.query(`DROP FUNCTION "${fixture.schema}".installation_unrelated()`);
    }
    await expect(
      fixture.raw.query(`SELECT "${fixture.schema}".installation_lifecycle_read('public')`),
    ).rejects.toMatchObject({ code: '42501' });
  });
  it('rechecks grant revocation after acquisition before applying', async () => {
    const store = fixture.store();
    const expectedBinding = await store.read();
    await fixture.owner.query(
      `UPDATE "${fixture.schema}".installation_control_grants SET enabled=false WHERE role_name=$1`,
      [fixture.role],
    );
    try {
      await expect(
        store.apply({
          deliveryId: randomUUID(),
          expectedRevision: expectedBinding.revision,
          expectedBinding,
          observation: fixture.observation(),
        }),
      ).rejects.toMatchObject({ reason: 'unavailable' });
    } finally {
      await fixture.owner.query(
        `UPDATE "${fixture.schema}".installation_control_grants SET enabled=true WHERE role_name=$1`,
        [fixture.role],
      );
    }
  });
  it('does not overwrite an administrator suspension performed during acquisition', async () => {
    const store = fixture.store();
    const expectedBinding = await store.read();
    await fixture.admin.query(
      `UPDATE "${fixture.schema}".installations SET suspended_at='2026-11-13T12:00:00Z' WHERE id=$1`,
      [fixture.installationId],
    );
    await expect(
      store.apply({
        deliveryId: randomUUID(),
        expectedRevision: expectedBinding.revision,
        expectedBinding,
        observation: fixture.observation(),
      }),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    expect(await store.read()).toMatchObject({ state: 'suspended', revision: '0' });
  });
  it('fails closed if a protected capability table changes owner', async () => {
    const owner = await fixture.admin.query<{ name: string }>(
      `SELECT pg_catalog.pg_get_userbyid(c.relowner) AS name FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relname='installation_lifecycle_state'`,
      [fixture.schema],
    );
    const name = owner.rows[0]!.name.replaceAll('"', '""');
    await fixture.admin.query(
      `ALTER TABLE "${fixture.schema}".installation_lifecycle_state OWNER TO CURRENT_USER`,
    );
    try {
      await expect(fixture.store().read()).rejects.toMatchObject({ reason: 'unavailable' });
    } finally {
      await fixture.admin.query(
        `ALTER TABLE "${fixture.schema}".installation_lifecycle_state OWNER TO "${name}"`,
      );
    }
  });
  it('suspends, removes this installation bindings and makes subsequent state unavailable to route lookup', async () => {
    const store = await active();
    const expectedBinding = await store.read();
    const plannerId = randomUUID();
    await fixture.admin.query(
      `INSERT INTO "${fixture.schema}".installations(id,tenant_id,organization_id,github_installation_id,app_slug,app_namespace,github_app_id) VALUES($1,$2,$3,101,'planner','planner',202)`,
      [plannerId, fixture.tenantId, fixture.organizationId],
    );
    await fixture.admin.query(
      `INSERT INTO "${fixture.schema}".repository_installation_bindings(tenant_id,repository_id,installation_id,organization_id,app_namespace,github_app_id) SELECT tenant_id,id,$1,organization_id,'planner',202 FROM "${fixture.schema}".repositories WHERE tenant_id=$2 AND github_repo_id=301`,
      [plannerId, fixture.tenantId],
    );
    expect(
      await store.apply({
        deliveryId: randomUUID(),
        expectedRevision: expectedBinding.revision,
        expectedBinding,
        observation: fixture.observation({
          state: 'suspended',
          suspendedAt: '2026-11-13T12:00:00.000Z',
          repositories: [],
        }),
      }),
    ).toMatchObject({ status: 'applied', state: 'suspended' });
    expect((await store.read()).state).toBe('suspended');
    const routes = await fixture.admin.query(
      `SELECT 1 FROM "${fixture.schema}".webhook_installation_routes WHERE installation_id=$1`,
      [fixture.installationId],
    );
    expect(routes.rows).toHaveLength(0);
    const bindings = await fixture.admin.query(
      `SELECT 1 FROM "${fixture.schema}".repository_installation_bindings WHERE installation_id=$1`,
      [fixture.installationId],
    );
    expect(bindings.rows).toHaveLength(0);
    const planner = await fixture.admin.query(
      `SELECT r.archived FROM "${fixture.schema}".repository_installation_bindings b JOIN "${fixture.schema}".repositories r ON r.id=b.repository_id WHERE b.app_namespace='planner'`,
    );
    expect(planner.rows).toEqual([{ archived: false }]);
  });
  it('refuses lifecycle downgrade with retained evidence and restores forced RLS', async () => {
    const store = await active();
    const inverse = readFileSync(
      new URL('../migrations/0034_installation_lifecycle.down.sql', import.meta.url),
      'utf8',
    );
    const client = await fixture.owner.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL search_path TO "${fixture.schema}", public`);
      await expect(client.query(inverse)).rejects.toThrow(
        'installation lifecycle data must be retained',
      );
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
    expect((await store.read()).revision).toBe('1');
    const tables = await fixture.admin.query(
      `SELECT relname, relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND relname=ANY($2::text[]) ORDER BY relname`,
      [fixture.schema, ['installation_lifecycle_receipts', 'installation_lifecycle_state']],
    );
    expect(tables.rows).toEqual([
      { relname: 'installation_lifecycle_receipts', relforcerowsecurity: true },
      { relname: 'installation_lifecycle_state', relforcerowsecurity: true },
    ]);
    const receipts = await fixture.admin.query(
      `SELECT count(*)::int AS count FROM "${fixture.schema}".installation_lifecycle_receipts`,
    );
    expect(receipts.rows).toEqual([{ count: 1 }]);
  });
  it('replays exact transition requests, including after deletion', async () => {
    const store = fixture.store();
    for (const observation of [
      fixture.observation({
        state: 'suspended',
        suspendedAt: '2026-11-13T12:00:00.000Z',
        repositories: [],
      }),
      fixture.observation(),
      fixture.observation({ state: 'deleted', repositories: [] }),
    ]) {
      const expectedBinding = await store.read();
      const request = {
        deliveryId: randomUUID(),
        expectedRevision: expectedBinding.revision,
        expectedBinding,
        observation,
      };
      const result = await store.apply(request);
      expect(await store.apply(request)).toEqual({ ...result, status: 'replayed' });
    }
  });
  it('retains repository identities while reusing a removed name', async () => {
    const store = await active();
    for (const repositories of [
      [],
      [
        {
          id: '302',
          ownerId: '42',
          fullName: 'installation-org/example',
          defaultBranch: 'main',
          archived: false,
        },
      ],
    ]) {
      const expectedBinding = await store.read();
      await store.apply({
        deliveryId: randomUUID(),
        expectedRevision: expectedBinding.revision,
        expectedBinding,
        observation: fixture.observation({ repositories }),
      });
    }
    const rows = await fixture.admin.query(
      `SELECT github_repo_id::text,full_name FROM "${fixture.schema}".repositories ORDER BY github_repo_id`,
    );
    expect(rows.rows[0].full_name).toMatch(/^~ctr-retired\//);
    expect(rows.rows[1]).toEqual({ github_repo_id: '302', full_name: 'installation-org/example' });
  });
  it('handles a rename and reuse in one complete snapshot', async () => {
    const store = await active();
    const original = await fixture.admin.query(
      `SELECT id,tenant_id FROM "${fixture.schema}".repositories WHERE github_repo_id=301`,
    );
    expect(original.rows).toHaveLength(1);
    expect(original.rows[0].tenant_id).toBe(fixture.tenantId);
    const expectedBinding = await store.read();
    await store.apply({
      deliveryId: randomUUID(),
      expectedRevision: expectedBinding.revision,
      expectedBinding,
      observation: fixture.observation({
        repositories: [
          {
            id: '302',
            ownerId: '42',
            fullName: 'installation-org/example',
            defaultBranch: 'main',
            archived: false,
          },
          {
            id: '301',
            ownerId: '42',
            fullName: 'installation-org/renamed',
            defaultBranch: 'main',
            archived: false,
          },
        ],
      }),
    });
    const rows = await fixture.admin.query(
      `SELECT github_repo_id::text,full_name FROM "${fixture.schema}".repositories ORDER BY github_repo_id`,
    );
    expect(rows.rows).toEqual([
      { github_repo_id: '301', full_name: 'installation-org/renamed' },
      { github_repo_id: '302', full_name: 'installation-org/example' },
    ]);
    const renamed = await fixture.admin.query(
      `SELECT id,tenant_id FROM "${fixture.schema}".repositories WHERE github_repo_id=301`,
    );
    expect(renamed.rows).toEqual(original.rows);
  });
  it('rejects database ownership despite revoked CREATE privilege', async () => {
    const db = await fixture.admin.query<{ name: string; owner: string }>(
      'SELECT datname AS name, pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname=current_database()',
    );
    const quote = (v: string) => `"${v.replaceAll('"', '""')}"`;
    const { name, owner } = db.rows[0]!;
    await fixture.admin.query(`ALTER DATABASE ${quote(name)} OWNER TO ${fixture.role}`);
    await fixture.admin.query(`REVOKE CREATE ON DATABASE ${quote(name)} FROM ${fixture.role}`);
    try {
      await expect(fixture.store().read()).rejects.toMatchObject({ reason: 'unsafe_role' });
    } finally {
      await fixture.admin.query(`ALTER DATABASE ${quote(name)} OWNER TO ${quote(owner)}`);
    }
  });
  it('rejects direct and cascading receipt truncation', async () => {
    await active();
    for (const sql of [
      `TRUNCATE "${fixture.schema}".installation_lifecycle_receipts`,
      `TRUNCATE "${fixture.schema}".installations CASCADE`,
    ])
      await expect(fixture.owner.query(sql)).rejects.toThrow('installation receipt is immutable');
  });
  it('records deletion irreversibly and rejects subsequent active observation', async () => {
    const store = fixture.store();
    const expectedBinding = await store.read();
    await store.apply({
      deliveryId: randomUUID(),
      expectedRevision: expectedBinding.revision,
      expectedBinding,
      observation: fixture.observation({ state: 'deleted', repositories: [] }),
    });
    const deleted = await store.read();
    expect(deleted.state).toBe('deleted');
    await expect(
      store.apply({
        deliveryId: randomUUID(),
        expectedRevision: deleted.revision,
        expectedBinding: deleted,
        observation: fixture.observation(),
      }),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    expect((await store.read()).state).toBe('deleted');
    const other = await fixture.admin.query(
      `SELECT 1 FROM "${fixture.schema}".installation_lifecycle_state WHERE tenant_id=$1`,
      [fixture.otherTenantId],
    );
    expect(other.rows).toHaveLength(0);
  });
});
