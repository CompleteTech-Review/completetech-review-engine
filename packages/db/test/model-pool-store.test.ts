import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { QueryResultRow } from 'pg';
import { createModelPoolStore } from '../src/model-pool-store.js';
import { createModelRegistryStore } from '../src/model-registry.js';
import { runMigrations } from '../src/migrations.js';
import {
  openTenantDatabase,
  type TenantDatabase,
  type TenantQueries,
} from '../src/tenant-database.js';
import { startDisposablePostgres, type DisposablePostgres } from './support/disposable-postgres.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
describe.skipIf(!enabled)('pool and tier metadata in PostgreSQL', () => {
  let fixture: DisposablePostgres;
  let db: TenantDatabase;
  let schema: string;
  const a = randomUUID(),
    b = randomUUID(),
    connectionId = randomUUID(),
    modelId = randomUUID(),
    secondModelId = randomUUID(),
    bModelId = randomUUID(),
    bPoolId = randomUUID(),
    poolId = randomUUID(),
    mappingId = randomUUID();
  const role = `pool_${randomUUID().replaceAll('-', '')}`,
    password = randomUUID();
  const definition = { id: poolId, version: 1, members: [{ modelId, modelVersion: 1 }] };
  beforeAll(async () => {
    fixture = await startDisposablePostgres();
    schema = fixture.schema;
    await runMigrations(fixture.worker, {
      directory: fileURLToPath(new URL('../migrations/', import.meta.url)),
      schema,
    });
    await fixture.admin.query(
      `INSERT INTO "${schema}".tenants(id,slug,name) VALUES ($1,'pool-a','A'),($2,'pool-b','B')`,
      [a, b],
    );
    await fixture.admin.query(`CREATE ROLE "${role}" LOGIN PASSWORD '${password}'`);
    await fixture.admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO "${role}"`);
    for (const table of [
      'provider_connection_versions',
      'provider_connection_states',
      'model_registry_versions',
      'model_registry_states',
      'allowed_model_pool_versions',
      'allowed_model_pool_members',
      'tier_mapping_versions',
    ])
      await fixture.admin.query(
        `GRANT SELECT,INSERT,UPDATE,DELETE ON "${schema}"."${table}" TO "${role}"`,
      );
    await fixture.admin.query(`GRANT SELECT,INSERT ON "${schema}".audit_events TO "${role}"`);
    await fixture.admin.query(
      `GRANT SELECT ON "${schema}".provider_activation_reviews TO "${role}"`,
    );
    const url = new URL('postgresql://localhost/postgres');
    url.username = role;
    url.password = password;
    url.searchParams.set('host', String(fixture.worker.options.host));
    url.searchParams.set('port', String(fixture.worker.options.port));
    db = openTenantDatabase({ connectionString: url.toString(), schema });
    const registry = createModelRegistryStore(db);
    await registry.registerConnection(a, {
      id: connectionId,
      version: 1,
      providerId: 'mock',
      endpointOrigin: 'mock://local',
      vaultReference: 'vault://local/mock',
    });
    for (const id of [modelId, secondModelId])
      await registry.registerModel(a, {
        id,
        version: 1,
        connectionId,
        connectionVersion: 1,
        modelAlias: 'test',
        capabilities: { streaming: true, structuredOutput: true },
        contextWindow: 100,
        maxOutputTokens: 20,
        promptCompatibility: 'plain-text/v1',
      });
  }, 30000);
  afterAll(async () => {
    await db?.close();
    await fixture?.close();
  });
  it('owner inverse sees retained tenant B records without B context and rolls back RLS changes', async () => {
    const registry = createModelRegistryStore(db);
    const connection = randomUUID(),
      model = bModelId,
      pool = bPoolId;
    await registry.registerConnection(b, {
      id: connection,
      version: 1,
      providerId: 'mock',
      endpointOrigin: 'mock://local',
      vaultReference: 'vault://local/mock',
    });
    await registry.registerModel(b, {
      id: model,
      version: 1,
      connectionId: connection,
      connectionVersion: 1,
      modelAlias: 'b',
      capabilities: { streaming: true, structuredOutput: true },
      contextWindow: 100,
      maxOutputTokens: 20,
      promptCompatibility: 'plain-text/v1',
    });
    const store = createModelPoolStore(db);
    await store.registerPool(b, {
      id: pool,
      version: 1,
      members: [{ modelId: model, modelVersion: 1 }],
    });
    const mapping = randomUUID();
    await store.registerTierMapping(b, {
      id: mapping,
      version: 1,
      tierKey: 'b',
      poolId: pool,
      poolVersion: 1,
    });
    const tables = [
      'allowed_model_pool_versions',
      'allowed_model_pool_members',
      'tier_mapping_versions',
    ];
    const inverse = await readFile(
      new URL('../migrations/0042_model_pools_and_tiers.down.sql', import.meta.url),
      'utf8',
    );
    const client = await fixture.worker.connect();
    try {
      const owner = await client.query(
        `SELECT r.rolsuper, r.rolbypassrls, bool_and(c.relowner = r.oid) AS owns_all FROM pg_roles r JOIN pg_class c ON c.relname = ANY($1::text[]) JOIN pg_namespace n ON n.oid = c.relnamespace WHERE r.rolname = current_user AND n.nspname = $2 GROUP BY r.rolsuper, r.rolbypassrls`,
        [tables, schema],
      );
      expect(owner.rows).toEqual([{ rolsuper: false, rolbypassrls: false, owns_all: true }]);
      expect(
        (await db.transaction(a, (q) => q.query('SELECT id FROM allowed_model_pool_versions')))
          .rows,
      ).toEqual([]);
      await client.query('BEGIN');
      await client.query(
        "SELECT set_config('search_path',$1,true), set_config('app.tenant_id',$2,true)",
        [`pg_catalog, "${schema}", pg_temp`, a],
      );
      await expect(client.query(inverse)).rejects.toMatchObject({
        code: '23514',
        message: 'pool rollback requires no retained records',
      });
      await client.query('ROLLBACK');
      const flags = await client.query(
        'SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relname=ANY($2::text[]) ORDER BY c.relname',
        [schema, tables],
      );
      expect(flags.rows).toHaveLength(3);
      expect(flags.rows.every((row) => row.relrowsecurity && row.relforcerowsecurity)).toBe(true);
      expect(
        (await db.transaction(a, (q) => q.query('SELECT id FROM allowed_model_pool_versions')))
          .rows,
      ).toEqual([]);
      expect(
        (await db.transaction(b, (q) => q.query('SELECT id FROM allowed_model_pool_versions')))
          .rows,
      ).toEqual([{ id: pool }]);
      for (const table of tables) {
        expect(
          (await db.transaction(a, (q) => q.query(`SELECT * FROM ${table}`))).rows,
        ).toHaveLength(0);
        expect(
          (await db.transaction(b, (q) => q.query(`SELECT * FROM ${table}`))).rows,
        ).toHaveLength(1);
      }
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
  it('persists exact definitions, rejects conflicting retries and grants no activation', async () => {
    const store = createModelPoolStore(db);
    expect(await store.registerPool(a, definition)).toEqual(definition);
    expect(await store.registerPool(a, definition)).toEqual(definition);
    await expect(
      store.registerPool(a, { ...definition, members: [{ modelId, modelVersion: 2 }] }),
    ).rejects.toMatchObject({ reason: 'conflict' });
    await expect(
      store.registerPool(a, {
        ...definition,
        id: randomUUID(),
        members: [...definition.members, ...definition.members],
      }),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    const rejectedPoolId = randomUUID();
    await expect(
      store.registerPool(b, { ...definition, id: rejectedPoolId }),
    ).rejects.toMatchObject({
      reason: 'not_found',
    });
    const mapping = { id: mappingId, version: 1, tierKey: 'opaque', poolId, poolVersion: 1 };
    expect(await store.registerTierMapping(a, mapping)).toEqual(mapping);
    expect(await store.registerTierMapping(a, mapping)).toEqual(mapping);
    await expect(
      store.registerTierMapping(a, { ...mapping, tierKey: 'different' }),
    ).rejects.toMatchObject({ reason: 'conflict' });
    await expect(
      store.registerTierMapping(b, { ...mapping, id: randomUUID() }),
    ).rejects.toMatchObject({ reason: 'not_found' });
    const selection = await createModelRegistryStore(db).getSelection(a, {
      modelId,
      modelVersion: 1,
    });
    expect(selection?.model.enabled).toBe(false);
    expect(selection?.connection.enabled).toBe(false);
    expect(selection?.model.health.status).toBe('unknown');
    expect(selection?.activationReview).toBeNull();
    // The preceding inverse test intentionally retains B's pool in this shared fixture.
    for (const [tenant, expectedId] of [
      [a, poolId],
      [b, bPoolId],
    ] as const) {
      expect(
        (
          await db.transaction(tenant, (q) =>
            q.query('SELECT id, version FROM allowed_model_pool_versions'),
          )
        ).rows,
      ).toEqual([{ id: expectedId, version: 1 }]);
    }
    for (const [tenant, hiddenId] of [
      [a, bPoolId],
      [b, poolId],
      [a, rejectedPoolId],
      [b, rejectedPoolId],
    ] as const) {
      expect(
        (
          await db.transaction(tenant, (q) =>
            q.query(
              'SELECT id, version FROM allowed_model_pool_versions WHERE id=$1 AND version=$2',
              [hiddenId, 1],
            ),
          )
        ).rows,
      ).toEqual([]);
    }
  });
  it('registers a tier mapping and its derived audit event atomically', async () => {
    const { listTenantAuditEvents } = await import('../src/change-audit.js');
    const store = createModelPoolStore(db);
    const mapping = {
      id: randomUUID(),
      version: 2,
      tierKey: 'audited-tier',
      poolId,
      poolVersion: 1,
    };
    const audit = {
      eventId: randomUUID(),
      actor: { type: 'system' as const, id: 'registration-worker' },
    };
    await expect(
      Promise.all([
        store.registerTierMappingAudited(a, mapping, audit),
        store.registerTierMappingAudited(a, mapping, audit),
      ]),
    ).resolves.toEqual([mapping, mapping]);
    const page = await listTenantAuditEvents(db, a, { action: 'model.registered' });
    expect(page.events.filter((entry) => entry.id === audit.eventId)).toMatchObject([
      {
        tenantId: a,
        actor: { type: 'system', id: 'registration-worker' },
        action: 'model.registered',
        scope: 'tenant',
        resource: { type: 'tier_mapping', id: mapping.id },
        details: {
          tier_key: 'audited-tier',
          tier_mapping_version: 2,
          pool_id: poolId,
          pool_version: 1,
        },
      },
    ]);
    expect(
      (await listTenantAuditEvents(db, b)).events.some((entry) => entry.id === audit.eventId),
    ).toBe(false);

    const collision = randomUUID();
    await db.transaction(a, (q) =>
      q.query(
        `INSERT INTO audit_events (id,tenant_id,actor_type,actor_id,action,scope,details) VALUES ($1,$2,'system','other','model.updated','tenant','{}'::jsonb)`,
        [collision, a],
      ),
    );
    const rolledBack = {
      id: randomUUID(),
      version: 1,
      tierKey: 'rollback',
      poolId,
      poolVersion: 1,
    };
    await expect(
      store.registerTierMappingAudited(a, rolledBack, { ...audit, eventId: collision }),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    expect(await store.getTierMapping(a, rolledBack)).toBeNull();

    const existing = { id: randomUUID(), version: 1, tierKey: 'existing', poolId, poolVersion: 1 };
    await store.registerTierMapping(a, existing);
    await expect(
      store.registerTierMappingAudited(
        a,
        { ...existing, tierKey: 'conflict' },
        {
          eventId: randomUUID(),
          actor: audit.actor,
        },
      ),
    ).rejects.toMatchObject({ reason: 'conflict' });
    expect(
      (await listTenantAuditEvents(db, a)).events.filter(
        (entry) => entry.resource.id === existing.id,
      ),
    ).toHaveLength(0);
  });
  it('retains exact pool references across opaque mapping versions', async () => {
    const { createModelPoolStore: createStore } = await import('../src/index.js');
    const store = createStore(db);
    const id = randomUUID();
    const mapping = randomUUID();
    const firstPool = { id, version: 1, members: [{ modelId, modelVersion: 1 }] };
    const secondPool = { id, version: 2, members: [{ modelId: secondModelId, modelVersion: 1 }] };
    const first = { id: mapping, version: 1, tierKey: 'opaque', poolId: id, poolVersion: 1 };
    const second = { ...first, version: 2, poolVersion: 2 };
    await store.registerPool(a, firstPool);
    await store.registerPool(a, secondPool);
    await store.registerTierMapping(a, first);

    const history = () =>
      db.transaction(a, async (q) => {
        const result = await q.query<{
          id: string;
          version: number;
          tierKey: string;
          poolId: string;
          poolVersion: number;
          modelId: string;
          modelVersion: number;
        }>(
          `SELECT t.id, t.version, t.tier_key AS "tierKey", t.pool_id AS "poolId",
                  t.pool_version AS "poolVersion", m.model_id AS "modelId",
                  m.model_version AS "modelVersion"
             FROM tier_mapping_versions t
             JOIN allowed_model_pool_members m
               ON m.tenant_id = t.tenant_id AND m.pool_id = t.pool_id
              AND m.pool_version = t.pool_version
            WHERE t.id = $1 ORDER BY t.version, m.ordinal`,
          [mapping],
        );
        return result.rows;
      });
    const firstRow = { ...first, modelId, modelVersion: 1 };
    expect(await history()).toEqual([firstRow]);
    await store.registerTierMapping(a, second);
    expect(await store.getTierMapping(a, { id: mapping, version: 1 })).toEqual({
      ...first,
      members: [{ modelId, modelVersion: 1 }],
    });
    expect(await store.getTierMapping(a, { id: mapping, version: 2 })).toEqual({
      ...second,
      members: [{ modelId: secondModelId, modelVersion: 1 }],
    });
    expect(await store.getTierMapping(b, { id: mapping, version: 1 })).toBeNull();
    expect(await store.getTierMapping(a, { id: mapping, version: 3 })).toBeNull();
    expect(await history()).toEqual([
      firstRow,
      { ...second, modelId: secondModelId, modelVersion: 1 },
    ]);
    expect(await store.registerTierMapping(a, first)).toEqual(first);
    expect(await history()).toEqual([
      firstRow,
      { ...second, modelId: secondModelId, modelVersion: 1 },
    ]);
  });
  it('attributes deferred completeness, parent and cross-tenant model failures', async () => {
    const client = await fixture.worker.connect();
    const rejectedIds: string[] = [];
    const begin = async () => {
      await client.query('BEGIN');
      await client.query(
        "SELECT set_config('search_path',$1,true), set_config('app.tenant_id',$2,true)",
        [`pg_catalog, "${schema}", pg_temp`, a],
      );
    };
    const header = (id: string, count: number) =>
      client.query('INSERT INTO allowed_model_pool_versions VALUES ($1,$2,1,$3)', [a, id, count]);
    const member = (id: string, ordinal: number, model: string) =>
      client.query('INSERT INTO allowed_model_pool_members VALUES ($1,$2,1,$3,$4,1)', [
        a,
        id,
        ordinal,
        model,
      ]);
    try {
      const fk = await client.query<{ conname: string; target: string }>(
        `SELECT c.conname, r.relname AS target FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace JOIN pg_class r ON r.oid=c.confrelid WHERE n.nspname=$1 AND t.relname='allowed_model_pool_members' AND c.contype='f'`,
        [schema],
      );
      const poolFk = fk.rows.find((row) => row.target === 'allowed_model_pool_versions')!.conname;
      const modelFk = fk.rows.find((row) => row.target === 'model_registry_versions')!.conname;
      let id = randomUUID();
      rejectedIds.push(id);
      await begin();
      await header(id, 1);
      await expect(client.query('COMMIT')).rejects.toMatchObject({
        code: '23514',
        message: 'pool membership incomplete',
      });
      await client.query('ROLLBACK');
      id = randomUUID();
      rejectedIds.push(id);
      await begin();
      await header(id, 2);
      await member(id, 1, modelId);
      await expect(client.query('COMMIT')).rejects.toMatchObject({
        code: '23514',
        message: 'pool membership incomplete',
      });
      await client.query('ROLLBACK');
      id = randomUUID();
      rejectedIds.push(id);
      await begin();
      await header(id, 1);
      await member(id, 0, modelId);
      await member(id, 1, secondModelId);
      await expect(client.query('COMMIT')).rejects.toMatchObject({
        code: '23514',
        message: 'pool member ordinal outside definition',
      });
      await client.query('ROLLBACK');
      id = randomUUID();
      rejectedIds.push(id);
      await begin();
      await member(id, 0, modelId);
      await expect(client.query('COMMIT')).rejects.toMatchObject({
        code: '23503',
        constraint: poolFk,
      });
      await client.query('ROLLBACK');
      id = randomUUID();
      rejectedIds.push(id);
      await begin();
      await header(id, 1);
      await expect(member(id, 0, bModelId)).rejects.toMatchObject({
        code: '23503',
        constraint: modelFk,
      });
      await client.query('ROLLBACK');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    const rows = await db.transaction(a, (q) =>
      q.query('SELECT id FROM allowed_model_pool_versions WHERE id=ANY($1::uuid[])', [rejectedIds]),
    );
    const members = await db.transaction(a, (q) =>
      q.query('SELECT pool_id FROM allowed_model_pool_members WHERE pool_id=ANY($1::uuid[])', [
        rejectedIds,
      ]),
    );
    expect(rows.rows).toEqual([]);
    expect(members.rows).toEqual([]);
  });
  it('serializes concurrent first registrations with one complete winner', async () => {
    async function race<T>(
      table: string,
      first: (store: ReturnType<typeof createModelPoolStore>, signal: AbortSignal) => Promise<T>,
      second: (store: ReturnType<typeof createModelPoolStore>, signal: AbortSignal) => Promise<T>,
    ) {
      let release!: () => void,
        entered!: (pid: number) => void,
        secondEntered!: (pid: number) => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const firstPid = new Promise<number>((resolve) => {
        entered = resolve;
      });
      const secondPid = new Promise<number>((resolve) => {
        secondEntered = resolve;
      });
      const controllers = [new AbortController(), new AbortController()];
      const callbacks: Promise<unknown>[] = [];
      const wrap = (isFirst: boolean): TenantDatabase => ({
        close: async () => {},
        transaction: (tenant, operation, signal) =>
          db.transaction(
            tenant,
            (q) => {
              const callback = (async () => {
                const pid = (await q.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))
                  .rows[0]!.pid;
                if (!isFirst) secondEntered(pid);
                const delegated: TenantQueries = {
                  async query<R extends QueryResultRow>(sql: string, values?: unknown[]) {
                    const result = await q.query<R>(sql, values);
                    if (isFirst && sql.startsWith(`INSERT INTO ${table} `)) {
                      entered(pid);
                      await gate;
                    }
                    return result;
                  },
                };
                return operation(delegated);
              })();
              callbacks.push(callback);
              return callback;
            },
            signal,
          ),
      });
      // Observe each registration immediately, including failures before either PID is published.
      const operations: Promise<PromiseSettledResult<T>>[] = [];
      const observe = (promise: Promise<T>) =>
        promise.then(
          (value) => ({ status: 'fulfilled', value }) as PromiseFulfilledResult<T>,
          (reason) => ({ status: 'rejected', reason }) as PromiseRejectedResult,
        );
      const ready = async (
        pid: Promise<number>,
        outcome: Promise<PromiseSettledResult<T>>,
        label: string,
      ) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          return await Promise.race([
            pid,
            outcome.then((result) => {
              throw new Error(`${label} finished before readiness: ${result.status}`);
            }),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error(`${label} readiness timed out`)), 1500);
            }),
          ]);
        } finally {
          if (timer) clearTimeout(timer);
        }
      };
      let observed = false;
      try {
        operations.push(observe(first(createModelPoolStore(wrap(true)), controllers[0]!.signal)));
        const ownerPid = await ready(firstPid, operations[0]!, 'first registration');
        operations.push(observe(second(createModelPoolStore(wrap(false)), controllers[1]!.signal)));
        const waiterPid = await ready(secondPid, operations[1]!, 'second registration');
        let waiterFinished = false;
        void operations[1]!.then(() => {
          waiterFinished = true;
        });
        // SET is session-local on this checked-out client; the server cancels slow observations.
        const admin = await fixture.admin.connect();
        try {
          await admin.query("SET statement_timeout = '500ms'");
          const deadline = performance.now() + 2000;
          let blocked = false;
          while (performance.now() < deadline && !blocked) {
            if (waiterFinished)
              throw new Error('second registration finished before lock observation');
            const observation = await admin.query<{ blocked: boolean }>(
              'SELECT $1::int = ANY(pg_blocking_pids($2::int)) AS blocked',
              [ownerPid, waiterPid],
            );
            blocked = observation.rows[0]!.blocked;
          }
          expect(blocked).toBe(true);
          observed = true;
        } finally {
          admin.release(true);
        }
      } finally {
        release();
        if (!observed) controllers.forEach((controller) => controller.abort());
        await Promise.all(operations);
        await Promise.allSettled(callbacks);
      }
      return Promise.all(operations);
    }
    for (const conflict of [false, true]) {
      const id = randomUUID();
      const first = { id, version: 1, members: [{ modelId, modelVersion: 1 }] };
      const second = conflict
        ? { ...first, members: [{ modelId: secondModelId, modelVersion: 1 }] }
        : first;
      const outcomes = await race(
        'allowed_model_pool_versions',
        (store, signal) => store.registerPool(a, first, signal),
        (store, signal) => store.registerPool(a, second, signal),
      );
      expect(outcomes[0]).toMatchObject({ status: 'fulfilled', value: first });
      expect(outcomes[1]).toMatchObject(
        conflict
          ? { status: 'rejected', reason: { reason: 'conflict' } }
          : { status: 'fulfilled', value: first },
      );
      const headers = await db.transaction(a, (q) =>
        q.query('SELECT member_count FROM allowed_model_pool_versions WHERE id=$1', [id]),
      );
      const members = await db.transaction(a, (q) =>
        q.query(
          'SELECT ordinal,model_id,model_version FROM allowed_model_pool_members WHERE pool_id=$1 ORDER BY ordinal',
          [id],
        ),
      );
      expect(headers.rows).toEqual([{ member_count: 1 }]);
      expect(members.rows).toEqual([{ ordinal: 0, model_id: modelId, model_version: 1 }]);
    }
    for (const conflict of [false, true]) {
      const first = { id: randomUUID(), version: 1, tierKey: 'first', poolId, poolVersion: 1 };
      const second = conflict ? { ...first, tierKey: 'other' } : first;
      const outcomes = await race(
        'tier_mapping_versions',
        (store, signal) => store.registerTierMapping(a, first, signal),
        (store, signal) => store.registerTierMapping(a, second, signal),
      );
      expect(outcomes[0]).toMatchObject({ status: 'fulfilled', value: first });
      expect(outcomes[1]).toMatchObject(
        conflict
          ? { status: 'rejected', reason: { reason: 'conflict' } }
          : { status: 'fulfilled', value: first },
      );
      const mappings = await db.transaction(a, (q) =>
        q.query('SELECT tier_key,pool_id,pool_version FROM tier_mapping_versions WHERE id=$1', [
          first.id,
        ]),
      );
      expect(mappings.rows).toEqual([{ tier_key: 'first', pool_id: poolId, pool_version: 1 }]);
    }
  });
  it('rejects mutation, extra members, truncate and retained-data rollback', async () => {
    await expect(
      db.transaction(a, (q) =>
        q.query('DELETE FROM allowed_model_pool_members WHERE pool_id=$1', [poolId]),
      ),
    ).rejects.toThrow();
    await expect(
      db.transaction(a, (q) =>
        q.query('UPDATE tier_mapping_versions SET tier_key=$1 WHERE id=$2', ['other', mappingId]),
      ),
    ).rejects.toThrow();
    const client = await fixture.worker.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        "SELECT set_config('search_path',$1,true), set_config('app.tenant_id',$2,true)",
        [`pg_catalog, "${schema}", pg_temp`, a],
      );
      await client.query('INSERT INTO allowed_model_pool_members VALUES ($1,$2,1,1,$3,1)', [
        a,
        poolId,
        secondModelId,
      ]);
      await expect(client.query('COMMIT')).rejects.toMatchObject({
        code: '23514',
        message: 'pool member ordinal outside definition',
      });
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
    const members = await db.transaction(a, (q) =>
      q.query(
        'SELECT ordinal, model_id, model_version FROM allowed_model_pool_members WHERE pool_id=$1 ORDER BY ordinal',
        [poolId],
      ),
    );
    expect(members.rows).toEqual([{ ordinal: 0, model_id: modelId, model_version: 1 }]);
    await expect(
      fixture.admin.query(`TRUNCATE "${schema}".allowed_model_pool_versions CASCADE`),
    ).rejects.toThrow();
  });
});
