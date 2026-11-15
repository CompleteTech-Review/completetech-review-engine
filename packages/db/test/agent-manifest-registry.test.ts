import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { canonicalManifest } from '../src/agent-manifest-canonical.js';
import { createAgentManifestRegistry } from '../src/agent-manifest-registry.js';
import { runMigrations } from '../src/migrations.js';
import { startDisposablePostgres, type DisposablePostgres } from './support/disposable-postgres.js';

const example = () => JSON.parse(readFileSync(new URL('../../../schemas/examples/agent-dedicated.v1.json', import.meta.url), 'utf8'));

describe('trusted V1 manifest registry boundary', () => {
  it('snapshots before checkout and returns a separately frozen record', async () => {
    const input = example(); const original = canonicalManifest(input);
    let provide!: (client: PoolClient) => void;
    const pool = { connect: () => new Promise<PoolClient>((resolve) => { provide = resolve; }) } as unknown as Pool;
    const client = {
      query: async (sql: string) => sql.startsWith('SELECT') ? { rows: [{ id: randomUUID(), key: original.snapshot && input.key, version: input.version, name: input.name, checksum: original.checksum, document: JSON.parse(original.canonical) }] } : { rows: [] },
      release: () => {},
    } as unknown as PoolClient;
    const store = createAgentManifestRegistry(pool, { schema: 'public', registrar: 'test-registrar' });
    const pending = store.register(input);
    input.budget.maxTurns = 99;
    provide(client);
    const result = await pending;
    expect(result.document.budget.maxTurns).toBe(4);
    expect(Object.isFrozen(result.document)).toBe(true);
    expect(Object.isFrozen(result.document.budget)).toBe(true);
  });
  it('rejects invalid input before attempting database checkout', async () => {
    let calls = 0;
    const pool = { connect: async () => { calls++; throw Error('private'); } } as unknown as Pool;
    const store = createAgentManifestRegistry(pool, { schema: 'public', registrar: 'trusted' });
    await expect(store.register({})).rejects.toMatchObject({ reason: 'invalid_input' });
    await expect(store.load({ key: '../bad', version: '1.0.0' })).rejects.toMatchObject({ reason: 'invalid_input' });
    expect(calls).toBe(0);
  });
  it('fails closed on a stored name or checksum mismatch without leaking values', async () => {
    const input = example(); const encoded = canonicalManifest(input);
    for (const field of ['name', 'checksum'] as const) {
      const row = { id: randomUUID(), key: input.key, version: input.version, name: input.name, document: input, checksum: encoded.checksum, [field]: 'private-value' };
      const client = { query: async () => ({ rows: [row] }), release: () => {} } as unknown as PoolClient;
      const fake = { connect: async () => client } as unknown as Pool;
      const store = createAgentManifestRegistry(fake, { schema: 'public', registrar: 'trusted' });
      const result = await store.load({ key: input.key, version: input.version }).catch((error: Error & { reason?: string }) => error);
      expect(result).toMatchObject({ reason: 'unverified' });
      expect(String(result)).not.toContain('private-value');
    }
  });
  it('keeps the primary reason and records rollback failure without leaking it', async () => {
    const input = example();
    const row = { id: randomUUID(), key: input.key, version: input.version, name: 'bad', document: input, checksum: '0'.repeat(64) };
    const client = { query: async (sql: string) => {
      if (sql === 'ROLLBACK') throw new Error('private rollback');
      return sql.startsWith('SELECT') ? { rows: [row] } : { rows: [] };
    }, release: () => {} } as unknown as PoolClient;
    const store = createAgentManifestRegistry({ connect: async () => client } as unknown as Pool, { schema: 'public', registrar: 'trusted' });
    const result = await store.register(input).catch((error: Error & { reason?: string }) => error);
    expect(result).toMatchObject({ reason: 'unverified', cleanupFailed: true });
    expect(String(result)).not.toContain('private rollback');
  });

});

describe.skipIf(!process.env['CTR_FIXTURE_TESTS'])('global V1 registry on disposable PostgreSQL', () => {
  let fixture: DisposablePostgres; let pool: Pool; let schema: string;
  const role = `registry_${randomUUID().replaceAll('-', '')}`; const password = randomUUID();
  beforeAll(async () => {
    fixture = await startDisposablePostgres(); schema = fixture.schema;
    await runMigrations(fixture.worker, { directory: fileURLToPath(new URL('../migrations/', import.meta.url)), schema });
    await fixture.admin.query(`CREATE ROLE "${role}" LOGIN PASSWORD '${password}'`);
    await fixture.admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO "${role}"`);
    await fixture.admin.query(`GRANT SELECT, INSERT ON "${schema}".agent_manifests TO "${role}"`);
    await fixture.admin.query(`GRANT UPDATE (id) ON "${schema}".agent_manifests TO "${role}"`);
    pool = new Pool({ ...fixture.worker.options, user: role, password, max: 3, connectionTimeoutMillis: 1000 });
  }, 30000);
  afterAll(async () => {
    try { await pool?.end(); } finally { await fixture?.close(); }
  });
  it('registers and reads exact identity, converges and rejects different content', async () => {
    const store = createAgentManifestRegistry(pool, { schema, registrar: 'fixture-server' });
    const input = example(); input.key = 'registry-example';
    const [first, second] = await Promise.all([store.register(input), store.register(input)]);
    expect(first.id).toBe(second.id);
    expect((await store.load({ key: input.key, version: input.version }))?.id).toBe(first.id);
    await expect(store.register({ ...input, name: 'Different' })).rejects.toMatchObject({ reason: 'conflict' });
    const rows = await fixture.admin.query(`SELECT count(*)::int AS n FROM "${schema}".agent_manifests WHERE key=$1 AND version=$2`, [input.key, input.version]);
    expect(rows.rows[0].n).toBe(1);
  });
  it('refuses corrupt, legacy-checksum or name-mismatched rows', async () => {
    const store = createAgentManifestRegistry(pool, { schema, registrar: 'fixture-server' });
    const input = example(); input.key = 'registry-legacy';
    await fixture.admin.query(`INSERT INTO "${schema}".agent_manifests(key,version,name,document,checksum,created_by) VALUES($1,$2,$3,$4::jsonb,$5,'fixture')`, [input.key, input.version, 'wrong name', JSON.stringify(input), '0'.repeat(64)]);
    await expect(store.load({ key: input.key, version: input.version })).rejects.toMatchObject({ reason: 'unverified' });
    await expect(store.register(input)).rejects.toMatchObject({ reason: 'unverified' });
  });
  it('holds a share lock against direct updates until transaction completion', async () => {
    const store = createAgentManifestRegistry(pool, { schema, registrar: 'fixture-server' });
    const input = example(); input.key = 'registry-lock';
    const record = await store.register(input);
    const reader = await pool.connect();
    try {
      await reader.query('BEGIN');
      await reader.query(`SELECT id FROM "${schema}".agent_manifests WHERE id=$1 FOR SHARE`, [record.id]);
      const writer = await fixture.admin.connect();
      try {
        await writer.query('BEGIN');
        await writer.query("SET LOCAL lock_timeout='500ms'");
        await expect(writer.query(`UPDATE "${schema}".agent_manifests SET name='changed' WHERE id=$1`, [record.id])).rejects.toMatchObject({ code: '55P03' });
        await writer.query('ROLLBACK');
      } finally { writer.release(true); }
      await reader.query('ROLLBACK');
    } finally { reader.release(true); }
  });

});
