import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '../src/migrations.js';
import { createModelRegistryStore } from '../src/model-registry.js';
import { openTenantDatabase } from '../src/tenant-database.js';
import { startDisposablePostgres, type DisposablePostgres } from './support/disposable-postgres.js';
import { createModelFallbackStore } from '../src/model-fallback-store.js';
import type { TenantDatabase } from '../src/tenant-database.js';

const tenant = '11111111-1111-1111-1111-111111111111';
const id = '22222222-2222-2222-2222-222222222222';
const model = { modelId: '33333333-3333-3333-3333-333333333333', modelVersion: 1 };

describe('fallback store input boundary', () => {
  it('rejects invalid lists before opening a transaction', async () => {
    const transaction = vi.fn();
    const store = createModelFallbackStore({ transaction } as unknown as TenantDatabase);
    for (const input of [
      { id, version: 1, members: [model, model] },
      { id, version: 1, members: [{ ...model, modelVersion: 0 }] },
      { id, version: 0, members: [model] },
    ])
      await expect(store.register(tenant, input)).rejects.toMatchObject({
        reason: 'invalid_input',
      });
    expect(transaction).not.toHaveBeenCalled();
  });
  it('rejects invalid tenant before opening a transaction', async () => {
    const transaction = vi.fn();
    const store = createModelFallbackStore({ transaction } as unknown as TenantDatabase);
    await expect(store.register('bad', { id, version: 1, members: [model] })).rejects.toMatchObject(
      { reason: 'invalid_input' },
    );
    expect(transaction).not.toHaveBeenCalled();
  });
});

// PostgreSQL integration runs in the database CI job with its disposable fixture.

describe.skipIf(!process.env['DB_TESTS_REQUIRED'] && !process.env['CTR_FIXTURE_TESTS'])(
  'fallback persistence in PostgreSQL',
  () => {
    let fixture: DisposablePostgres;
    let db: TenantDatabase;
    const a = randomUUID(),
      b = randomUUID(),
      connection = randomUUID(),
      modelId = randomUUID();
    const listId = randomUUID(),
      otherId = randomUUID();
    beforeAll(async () => {
      fixture = await startDisposablePostgres();
      const schema = fixture.schema;
      await runMigrations(fixture.worker, {
        directory: fileURLToPath(new URL('../migrations/', import.meta.url)),
        schema,
      });
      await fixture.admin.query(
        `INSERT INTO "${schema}".tenants(id,slug,name) VALUES ($1,'fallback-a','A'),($2,'fallback-b','B')`,
        [a, b],
      );
      const role = `fallback_${randomUUID().replaceAll('-', '')}`,
        password = randomUUID();
      await fixture.admin.query(`CREATE ROLE "${role}" LOGIN PASSWORD '${password}'`);
      await fixture.admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO "${role}"`);
      for (const table of [
        'provider_connection_versions',
        'provider_connection_states',
        'model_registry_versions',
        'model_registry_states',
        'model_fallback_list_versions',
        'model_fallback_list_members',
      ])
        await fixture.admin.query(
          `GRANT SELECT,INSERT,UPDATE,DELETE ON "${schema}"."${table}" TO "${role}"`,
        );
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
        id: connection,
        version: 1,
        providerId: 'mock',
        endpointOrigin: 'mock://local',
        vaultReference: 'vault://local/mock',
      });
      for (const id of [modelId, otherId])
        await registry.registerModel(a, {
          id,
          version: 1,
          connectionId: connection,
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
    it('persists ordered versions and rejects conflicting or cross-tenant writes', async () => {
      const store = createModelFallbackStore(db);
      const definition = {
        id: listId,
        version: 1,
        members: [
          { modelId: otherId, modelVersion: 1 },
          { modelId, modelVersion: 1 },
        ],
      };
      const outcomes = await Promise.all([
        store.register(a, definition),
        store.register(a, definition),
      ]);
      expect(outcomes).toEqual([definition, definition]);
      expect(await store.get(a, { id: listId, version: 1 })).toEqual(definition);
      expect(await store.get(b, { id: listId, version: 1 })).toBeNull();
      await expect(
        store.register(a, { ...definition, members: [...definition.members].reverse() }),
      ).rejects.toMatchObject({ reason: 'conflict' });
      const deniedId = randomUUID();
      await expect(store.register(b, { ...definition, id: deniedId })).rejects.toMatchObject({
        reason: 'not_found',
      });
      expect(await store.get(b, { id: deniedId, version: 1 })).toBeNull();
      await expect(
        db.transaction(a, (q) =>
          q.query('DELETE FROM model_fallback_list_members WHERE list_id=$1', [listId]),
        ),
      ).rejects.toThrow();
    });
  },
);
