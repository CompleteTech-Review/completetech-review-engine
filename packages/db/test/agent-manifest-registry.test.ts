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
    for (const field of ['id', 'key', 'version', 'name', 'checksum', 'document'] as const) {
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

  it('rejects invalid constructor options without coercion', () => {
    const fake = { connect: async () => { throw Error('not reached'); } } as unknown as Pool;
    for (const options of [null, undefined, { schema: undefined, registrar: 'trusted' }, { schema: {}, registrar: 'trusted' }])
      expect(() => createAgentManifestRegistry(fake, options as never)).toThrow('invalid_input');
  });
  it('treats commit failure as uncertain and discards without leaking the driver error', async () => {
    const input = example(); const v = canonicalManifest(input); let discarded: unknown;
    const row = { id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', key: input.key, version: input.version, name: input.name, checksum: v.checksum, document: input };
    const client = { query: async (sql: string) => {
      if (sql === 'COMMIT') throw Error('private commit');
      return sql.startsWith('SELECT') ? { rows: [row] } : { rows: [] };
    }, release: (value: unknown) => { discarded = value; } } as unknown as PoolClient;
    const store = createAgentManifestRegistry({ connect: async () => client } as unknown as Pool, { schema: 'public', registrar: 'trusted' });
    const result = await store.register(input).catch((error: Error) => error);
    expect(result).toMatchObject({ reason: 'unavailable' });
    expect(String(result)).not.toContain('private commit'); expect(discarded).toBe(true);
  });

  it('redacts checkout, query and release failures', async () => {
    const input = example(); const v = canonicalManifest(input);
    const row = { id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', key: input.key, version: input.version, name: input.name, checksum: v.checksum, document: input };
    for (const phase of ['checkout', 'query', 'release'] as const) {
      let discarded: unknown;
      const client = { query: async (sql: string) => {
        if (phase === 'query' && sql.startsWith('SELECT')) throw Error('private-query');
        return sql.startsWith('SELECT') ? { rows: [row] } : { rows: [] };
      }, release: (value: unknown) => { discarded = value; if (phase === 'release') throw Error('private-release'); } } as unknown as PoolClient;
      const fake = { connect: async () => { if (phase === 'checkout') throw Error('private-checkout'); return client; } } as unknown as Pool;
      const store = createAgentManifestRegistry(fake, { schema: 'public', registrar: 'trusted' });
      const error = await store.register(input).catch((e: Error) => e);
      expect(error).toMatchObject({ reason: 'unavailable' });
      expect(String(error)).not.toContain('private-');
      if (phase === 'query') expect(discarded).toBe(true);
      if (phase === 'release') expect(error).toMatchObject({ cleanupFailed: true });
    }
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
  it('roundtrips canonical JSONB with Unicode and sorted numeric map keys', async () => {
    const store = createAgentManifestRegistry(pool, { schema, registrar: 'fixture-server' });
    const input = example(); input.key = 'registry-unicode'; input.name = 'é😀';
    input.severityMap = { '2': 'low', '10': 'high', 'security/no-eval': 'blocker' };
    const expected = canonicalManifest(input);
    const record = await store.register(input);
    const loaded = await store.load({ key: input.key, version: input.version });
    expect(record.checksum).toBe(expected.checksum);
    expect(canonicalManifest(loaded?.document).canonical).toBe(expected.canonical);
  });
  it('refuses corrupt, legacy-checksum or name-mismatched rows', async () => {
    const store = createAgentManifestRegistry(pool, { schema, registrar: 'fixture-server' });
    const input = example(); input.key = 'registry-legacy';
    await fixture.admin.query(`INSERT INTO "${schema}".agent_manifests(key,version,name,document,checksum,created_by) VALUES($1,$2,$3,$4::jsonb,$5,'fixture')`, [input.key, input.version, 'wrong name', JSON.stringify(input), '0'.repeat(64)]);
    await expect(store.load({ key: input.key, version: input.version })).rejects.toMatchObject({ reason: 'unverified' });
    await expect(store.register(input)).rejects.toMatchObject({ reason: 'unverified' });
  });
  it.each([false, true])('observes overlapping fresh registrations (different=%s)', async (different) => {
    const input = example(); input.key = `registry-race-${randomUUID()}`;
    const other = different ? { ...input, name: 'Different' } : input;
    let release!: () => void; let entered!: () => void; let secondPid!: (pid: number) => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const firstReady = new Promise<void>((resolve) => { entered = resolve; });
    const secondReady = new Promise<number>((resolve) => { secondPid = resolve; });
    const wrap = (first: boolean) => ({ connect: async () => {
      const client = await pool.connect();
      return { query: async (text: string, values?: unknown[]) => {
        const result = await client.query(text, values);
        if (!first && text.startsWith('BEGIN')) secondPid((await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
        if (first && text.startsWith('INSERT')) { entered(); await gate; }
        return result;
      }, release: (error?: Error | boolean) => client.release(error) } as unknown as PoolClient;
    } } as unknown as Pool);
    const first = createAgentManifestRegistry(wrap(true), { schema, registrar: 'fixture-server' }).register(input);
    const firstObserved = first.then(() => undefined, () => undefined);
    let second: Promise<unknown> | undefined; let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([firstReady, firstObserved.then(() => { throw Error('first ended before barrier'); }), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error('first barrier timeout')), 3000); })]);
      if (timer) clearTimeout(timer);
      second = createAgentManifestRegistry(wrap(false), { schema, registrar: 'fixture-server' }).register(other);
      const secondObserved = second.then(() => undefined, () => undefined);
      const pid = await Promise.race([secondReady, secondObserved.then(() => { throw Error('second ended before checkout'); }), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error('second barrier timeout')), 3000); })]);
      if (timer) clearTimeout(timer);
      const admin = await fixture.admin.connect();
      try {
        await admin.query("SET statement_timeout='500ms'");
        const deadline = Date.now() + 3000; let blocked = false;
        while (!blocked && Date.now() < deadline) {
          blocked = (await admin.query('SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked', [pid])).rows[0].blocked;
          if (!blocked) await new Promise((resolve) => setTimeout(resolve, 20));
        }
        expect(blocked).toBe(true);
      } finally { admin.release(true); }
      release();
      const outcomes = await Promise.allSettled([first, second]);
      expect(outcomes[0].status).toBe('fulfilled');
      if (different) expect(outcomes[1]).toMatchObject({ status: 'rejected', reason: { reason: 'conflict' } });
      else {
        expect(outcomes[1].status).toBe('fulfilled');
        if (outcomes[0].status === 'fulfilled' && outcomes[1].status === 'fulfilled') expect((outcomes[1].value as { id: string }).id).toBe(outcomes[0].value.id);
      }
      expect((await fixture.admin.query(`SELECT count(*)::int AS n FROM "${schema}".agent_manifests WHERE key=$1`, [input.key])).rows[0].n).toBe(1);
    } finally {
      if (timer) clearTimeout(timer); release();
      await Promise.allSettled(second ? [first, second] : [first]);
    }
  }, 15000);
  it('requires the locking-read privilege but permits SELECT-only loads', async () => {
    const store = createAgentManifestRegistry(pool, { schema, registrar: 'fixture-server' });
    const existing = example(); existing.key = 'registry-priv-existing';
    const registered = await store.register(existing);
    await fixture.admin.query(`REVOKE UPDATE (id) ON "${schema}".agent_manifests FROM "${role}"`);
    try {
      expect((await store.load({ key: existing.key, version: existing.version }))?.id).toBe(registered.id);
      const fresh = { ...existing, key: 'registry-priv-fresh' };
      await expect(store.register(fresh)).rejects.toMatchObject({ reason: 'unavailable' });
      expect((await fixture.admin.query(`SELECT count(*)::int AS n FROM "${schema}".agent_manifests WHERE key=$1`, [fresh.key])).rows[0].n).toBe(0);
    } finally { await fixture.admin.query(`GRANT UPDATE (id) ON "${schema}".agent_manifests TO "${role}"`); }
  });
  it('holds the store readback lock through commit on a verified replay', async () => {
    const input = example(); input.key = 'registry-lock';
    const initial = createAgentManifestRegistry(pool, { schema, registrar: 'fixture-server' });
    const record = await initial.register(input);
    let release!: () => void; let ready!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const entered = new Promise<void>((resolve) => { ready = resolve; });
    const wrapped = { connect: async () => {
      const client = await pool.connect();
      return {
        query: async (text: string, values?: unknown[]) => {
          const result = await client.query(text, values);
          if (text.includes('FOR SHARE')) { ready(); await gate; }
          return result;
        },
        release: (error?: Error | boolean) => client.release(error),
      } as unknown as PoolClient;
    } } as unknown as Pool;
    const pending = createAgentManifestRegistry(wrapped, { schema, registrar: 'fixture-server' }).register(input);
    const observed = pending.then(() => undefined, () => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([entered, observed.then(() => { throw Error('store finished before lock barrier'); }), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error('lock barrier timed out')), 3000); })]);
      const writer = await fixture.admin.connect();
      try {
        await writer.query('BEGIN'); await writer.query("SET LOCAL lock_timeout='500ms'");
        await expect(writer.query(`UPDATE "${schema}".agent_manifests SET name=name WHERE id=$1`, [record.id])).rejects.toMatchObject({ code: '55P03' });
        await writer.query('ROLLBACK');
        release();
        await expect(pending).resolves.toMatchObject({ id: record.id });
        await writer.query(`UPDATE "${schema}".agent_manifests SET name=name WHERE id=$1`, [record.id]);
      } finally { writer.release(true); }
    } finally { if (timer) clearTimeout(timer); release(); await observed; }
  });

});
