import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createModelPoolStore } from '../src/model-pool-store.js';
import { createModelRegistryStore } from '../src/model-registry.js';
import { runMigrations } from '../src/migrations.js';
import { openTenantDatabase, type TenantDatabase } from '../src/tenant-database.js';
import { startDisposablePostgres, type DisposablePostgres } from './support/disposable-postgres.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
describe.skipIf(!enabled)('pool and tier metadata in PostgreSQL', () => {
  let fixture: DisposablePostgres;
  let db: TenantDatabase;
  let schema: string;
  const a = randomUUID(), b = randomUUID(), connectionId = randomUUID(), modelId = randomUUID(), poolId = randomUUID(), mappingId = randomUUID();
  const role = `pool_${randomUUID().replaceAll('-', '')}`, password = randomUUID();
  const definition = { id: poolId, version: 1, members: [{ modelId, modelVersion: 1 }] };
  beforeAll(async () => {
    fixture = await startDisposablePostgres(); schema = fixture.schema;
    await runMigrations(fixture.worker, { directory: fileURLToPath(new URL('../migrations/', import.meta.url)), schema });
    await fixture.admin.query(`INSERT INTO "${schema}".tenants(id,slug,name) VALUES ($1,'pool-a','A'),($2,'pool-b','B')`, [a,b]);
    await fixture.admin.query(`CREATE ROLE "${role}" LOGIN PASSWORD '${password}'`);
    await fixture.admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO "${role}"`);
    for (const table of ['provider_connection_versions','provider_connection_states','model_registry_versions','model_registry_states','allowed_model_pool_versions','allowed_model_pool_members','tier_mapping_versions'])
      await fixture.admin.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON "${schema}"."${table}" TO "${role}"`);
    const url = new URL('postgresql://localhost/postgres'); url.username = role; url.password = password;
    url.searchParams.set('host', String(fixture.worker.options.host)); url.searchParams.set('port', String(fixture.worker.options.port));
    db = openTenantDatabase({ connectionString: url.toString(), schema });
    const registry = createModelRegistryStore(db);
    await registry.registerConnection(a, { id: connectionId, version: 1, providerId: 'mock', endpointOrigin: 'mock://local', vaultReference: 'vault://local/mock' });
    await registry.registerModel(a, { id: modelId, version: 1, connectionId, connectionVersion: 1, modelAlias: 'test', capabilities: { streaming: true, structuredOutput: true }, contextWindow: 100, maxOutputTokens: 20, promptCompatibility: 'plain-text/v1' });
  }, 30000);
  afterAll(async () => { await db?.close(); await fixture?.close(); });
  it('persists exact definitions, rejects conflicting retries and grants no activation', async () => {
    const store = createModelPoolStore(db);
    expect(await store.registerPool(a, definition)).toEqual(definition);
    expect(await store.registerPool(a, definition)).toEqual(definition);
    await expect(store.registerPool(a, { ...definition, members: [{modelId, modelVersion: 2}] })).rejects.toMatchObject({reason:'conflict'});
    await expect(store.registerPool(a, { ...definition, id: randomUUID(), members: [...definition.members, ...definition.members] })).rejects.toMatchObject({reason:'invalid_input'});
    await expect(store.registerPool(b, { ...definition, id: randomUUID() })).rejects.toMatchObject({reason:'not_found'});
    const mapping = { id: mappingId, version: 1, tierKey: 'opaque', poolId, poolVersion: 1 };
    expect(await store.registerTierMapping(a, mapping)).toEqual(mapping);
    expect(await store.registerTierMapping(a, mapping)).toEqual(mapping);
    await expect(store.registerTierMapping(a, {...mapping, tierKey: 'different'})).rejects.toMatchObject({reason:'conflict'});
    await expect(store.registerTierMapping(b, {...mapping, id: randomUUID()})).rejects.toMatchObject({reason:'not_found'});
    const selection = await createModelRegistryStore(db).getSelection(a, { modelId, modelVersion: 1 });
    expect(selection?.model.enabled).toBe(false); expect(selection?.connection.enabled).toBe(false);
    expect(selection?.model.health.status).toBe('unknown'); expect(selection?.activationReview).toBeNull();
    expect((await db.transaction(b, q => q.query('SELECT * FROM allowed_model_pool_versions'))).rows).toEqual([]);
  });
  it('rejects mutation, extra members, truncate and retained-data rollback', async () => {
    await expect(db.transaction(a, q => q.query('DELETE FROM allowed_model_pool_members WHERE pool_id=$1', [poolId]))).rejects.toThrow();
    await expect(db.transaction(a, q => q.query('UPDATE tier_mapping_versions SET tier_key=$1 WHERE id=$2', ['other',mappingId]))).rejects.toThrow();
    await expect(db.transaction(a, q => q.query('INSERT INTO allowed_model_pool_members VALUES ($1,$2,1,1,$3,1)', [a,poolId,modelId]))).rejects.toThrow();
    await expect(fixture.admin.query(`TRUNCATE "${schema}".allowed_model_pool_versions CASCADE`)).rejects.toThrow();
    const inverse = await readFile(new URL('../migrations/0042_model_pools_and_tiers.down.sql', import.meta.url), 'utf8');
    const client = await fixture.worker.connect();
    try {
      await client.query('BEGIN'); await client.query(`SET LOCAL search_path TO "${schema}", pg_catalog`);
      await expect(client.query(inverse)).rejects.toThrow(); await client.query('ROLLBACK');
    } finally { client.release(); }
  });
});
