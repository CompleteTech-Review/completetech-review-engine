import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createEvidenceMetadataStore,
  type EvidenceArtifactReservation,
  type EvidenceMetadataStore,
} from '../src/evidence-artifacts.js';
import { runMigrations } from '../src/migrations.js';
import { openTenantDatabase, type TenantDatabase } from '../src/tenant-database.js';
import { startDisposablePostgres, type DisposablePostgres } from './support/disposable-postgres.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const directory = fileURLToPath(new URL('../migrations/', import.meta.url));
const a = randomUUID();
const b = randomUUID();
const runA = randomUUID();
const runB = randomUUID();
const head = 'a'.repeat(40);
const digest = 'b'.repeat(64);
const cipherDigest = 'c'.repeat(64);
const expiry = '2030-01-01T00:00:00.000Z';

describe.skipIf(!enabled)('encrypted evidence metadata with a real restricted login', () => {
  let fixture: DisposablePostgres;
  let database: TenantDatabase;
  let store: EvidenceMetadataStore;
  let raw: Pool;

  const reservation = (overrides: Partial<EvidenceArtifactReservation> = {}) => ({
    tenantId: a,
    reviewRunId: runA,
    headSha: head,
    artifactId: randomUUID(),
    plaintextDigest: digest,
    plaintextBytes: 32,
    expiresAt: expiry,
    ...overrides,
  });

  beforeAll(async () => {
    fixture = await startDisposablePostgres();
    const schema = fixture.schema;
    await runMigrations(fixture.worker, { directory, schema });
    const password = randomUUID();
    await fixture.admin.query(`CREATE ROLE evidence_service LOGIN PASSWORD '${password}'`);
    await fixture.admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO evidence_service`);
    await fixture.admin.query(
      `GRANT SELECT, INSERT, UPDATE ON "${schema}".evidence_artifacts TO evidence_service`,
    );
    const url = new URL('postgresql://evidence_service@localhost/postgres');
    url.password = password;
    url.searchParams.set('host', String(fixture.worker.options.host));
    url.searchParams.set('port', String(fixture.worker.options.port));
    database = openTenantDatabase({ connectionString: url.toString(), schema, maxConnections: 2 });
    store = createEvidenceMetadataStore(database);
    raw = new Pool({ connectionString: url.toString(), max: 1 });
    for (const [tenant, run, number] of [
      [a, runA, 1],
      [b, runB, 2],
    ] as const) {
      const org = randomUUID();
      const installation = randomUUID();
      const repository = randomUUID();
      const pr = randomUUID();
      const snapshot = randomUUID();
      await fixture.admin.query(
        `INSERT INTO "${schema}".tenants (id,slug,name) VALUES ($1,$2,'Evidence tenant')`,
        [tenant, `evidence-${number}`],
      );
      await fixture.admin.query(
        `INSERT INTO "${schema}".organizations (id,tenant_id,github_org_id,login) VALUES ($1,$2,$3,$4)`,
        [org, tenant, number, `org-${number}`],
      );
      await fixture.admin.query(
        `INSERT INTO "${schema}".installations
         (id,tenant_id,organization_id,github_installation_id,app_slug) VALUES ($1,$2,$3,$4,'review')`,
        [installation, tenant, org, number],
      );
      await fixture.admin.query(
        `INSERT INTO "${schema}".repositories
         (id,tenant_id,organization_id,installation_id,github_repo_id,full_name)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [repository, tenant, org, installation, number, `org-${number}/repo`],
      );
      await fixture.admin.query(
        `INSERT INTO "${schema}".pull_requests
         (id,tenant_id,repository_id,github_pr_number,title,author_login,base_ref,head_ref,state)
         VALUES ($1,$2,$3,1,'Evidence','author','main','topic','open')`,
        [pr, tenant, repository],
      );
      await fixture.admin.query(
        `INSERT INTO "${schema}".commit_snapshots
         (id,tenant_id,repository_id,pull_request_id,head_sha) VALUES ($1,$2,$3,$4,$5)`,
        [snapshot, tenant, repository, pr, head],
      );
      await fixture.admin.query(
        `INSERT INTO "${schema}".review_runs
         (id,tenant_id,repository_id,pull_request_id,commit_snapshot_id,head_sha)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [run, tenant, repository, pr, snapshot, head],
      );
    }
  }, 30_000);

  afterAll(async () => {
    await Promise.all([database?.close(), raw?.end()]);
    await fixture?.close();
  });

  it('denies destructive privileges and preserves all tenants on owner rollback', async () => {
    const input = reservation({ tenantId: b, reviewRunId: runB });
    await store.reserve(input);
    const privileges = await raw.query<{
      can_delete: boolean;
      can_truncate: boolean;
      owns: boolean;
      bypass: boolean;
    }>(
      `SELECT has_table_privilege(current_user, $1, 'DELETE') AS can_delete,
              has_table_privilege(current_user, $1, 'TRUNCATE') AS can_truncate,
              c.relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user) AS owns,
              r.rolbypassrls AS bypass
       FROM pg_class c JOIN pg_roles r ON r.rolname = current_user WHERE c.oid = $1::regclass`,
      [`"${fixture.schema}".evidence_artifacts`],
    );
    expect(privileges.rows[0]).toEqual({
      can_delete: false,
      can_truncate: false,
      owns: false,
      bypass: false,
    });
    await expect(
      raw.query(`TRUNCATE "${fixture.schema}".evidence_artifacts`),
    ).rejects.toMatchObject({ code: '42501' });
    const down = await readFile(
      new URL('../migrations/0039_evidence_artifacts.down.sql', import.meta.url),
      'utf8',
    );
    const client = await fixture.worker.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL search_path TO "${fixture.schema}", pg_catalog`);
      await client.query('SET LOCAL row_security = off');
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      await expect(client.query(down)).rejects.toMatchObject({
        code: '23514',
        message: 'evidence rollback requires no retained artifact metadata',
      });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    const flags = await fixture.admin.query<{ relforcerowsecurity: boolean }>(
      `SELECT relforcerowsecurity FROM pg_class WHERE oid = $1::regclass`,
      [`"${fixture.schema}".evidence_artifacts`],
    );
    expect(flags.rows[0]?.relforcerowsecurity).toBe(true);
    expect((await store.find(input))?.status).toBe('pending');
  });

  it('reserves pending metadata before upload and converges concurrent identical replay', async () => {
    const input = reservation();
    const results = await Promise.all([store.reserve(input), store.reserve(input)]);
    expect(results).toEqual([
      { ...input, status: 'pending', cipherDigest: null },
      { ...input, status: 'pending', cipherDigest: null },
    ]);
    expect(await store.find(input)).toEqual(results[0]);
  });

  it('finalizes once and converges concurrent and subsequent identical ciphertext replay', async () => {
    const input = reservation();
    await store.reserve(input);
    const expected = { ...input, status: 'ready', cipherDigest };
    expect(
      await Promise.all([store.finalize(input, cipherDigest), store.finalize(input, cipherDigest)]),
    ).toEqual([expected, expected]);
    expect(await store.reserve(input)).toEqual(expected);
    expect(await store.find(input)).toEqual(expected);
  });

  it('rejects reusing identity with different plaintext, size, expiry, run or head', async () => {
    const input = reservation();
    await store.reserve(input);
    for (const change of [
      { plaintextDigest: 'd'.repeat(64) },
      { plaintextBytes: 33 },
      { expiresAt: '2031-01-01T00:00:00.000Z' },
      { reviewRunId: runB },
      { headSha: 'd'.repeat(40) },
    ])
      await expect(store.reserve({ ...input, ...change })).rejects.toMatchObject({
        reason: 'conflict',
      });
  });

  it('rejects changed ciphertext and never invents ready metadata for an unknown upload', async () => {
    const input = reservation();
    await expect(store.finalize(input, cipherDigest)).rejects.toMatchObject({
      reason: 'not_found',
    });
    await store.reserve(input);
    await store.finalize(input, cipherDigest);
    await expect(store.finalize(input, 'd'.repeat(64))).rejects.toMatchObject({
      reason: 'conflict',
    });
    expect((await store.find(input))?.cipherDigest).toBe(cipherDigest);
  });

  it('filters other tenants and binds the foreign key to the actual run head', async () => {
    const input = reservation();
    await store.reserve(input);
    expect(await store.find({ ...input, tenantId: b })).toBeUndefined();
    expect(await store.find({ ...input, headSha: 'e'.repeat(40) })).toBeUndefined();
    await expect(
      store.reserve(reservation({ tenantId: b, reviewRunId: runA })),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    await expect(store.reserve(reservation({ headSha: 'e'.repeat(40) }))).rejects.toMatchObject({
      reason: 'unavailable',
    });
    const own = reservation({ tenantId: b, reviewRunId: runB, artifactId: input.artifactId });
    expect((await store.reserve(own)).tenantId).toBe(b);
    expect(
      await database.transaction(
        a,
        async (queries) =>
          (await queries.query('SELECT id FROM evidence_artifacts WHERE tenant_id = $1', [b])).rows,
      ),
    ).toEqual([]);
    await expect(
      database.transaction(a, (queries) =>
        queries.query(
          `INSERT INTO evidence_artifacts
       (id,tenant_id,review_run_id,head_sha,plaintext_digest,plaintext_bytes,expires_at)
       VALUES ($1,$2,$3,$4,$5,32,$6)`,
          [randomUUID(), b, runB, head, digest, expiry],
        ),
      ),
    ).rejects.toThrow();
  });

  it('rejects absent tenant context at the real login boundary', async () => {
    await expect(
      raw.query(`SELECT * FROM "${fixture.schema}".evidence_artifacts`),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('never returns a reservation or ready state when its real transaction aborts before COMMIT', async () => {
    const failing = createEvidenceMetadataStore({
      transaction(tenantId, operation, signal) {
        return database.transaction(
          tenantId,
          async (queries) => {
            const value = await operation(queries);
            // Adapter SQL has completed. The checked factory must still reject a
            // COMMIT that PostgreSQL converts to ROLLBACK after a swallowed error.
            try {
              await queries.query('SELECT 1 / 0');
            } catch {
              // Deliberately simulate an upstream callback swallowing the SQL error.
            }
            return value;
          },
          signal,
        );
      },
      close: async () => {},
    });
    const input = reservation();
    await expect(failing.reserve(input)).rejects.toMatchObject({ reason: 'unavailable' });
    expect(await store.find(input)).toBeUndefined();
    await store.reserve(input);
    await expect(failing.finalize(input, cipherDigest)).rejects.toMatchObject({
      reason: 'unavailable',
    });
    expect((await store.find(input))?.status).toBe('pending');
  });

  it('leaves an interrupted finalization pending when cancellation arrives before COMMIT', async () => {
    const input = reservation();
    await store.reserve(input);
    const controller = new AbortController();
    const interrupted = createEvidenceMetadataStore({
      transaction(tenantId, operation, signal) {
        return database.transaction(
          tenantId,
          async (queries) => {
            const value = await operation(queries);
            controller.abort();
            return value;
          },
          signal,
        );
      },
      close: async () => {},
    });
    await expect(
      interrupted.finalize(input, cipherDigest, controller.signal),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    expect((await store.find(input))?.status).toBe('pending');
  });

  it('enforces immutability in SQL, including direct ready inserts and deletion', async () => {
    const input = reservation();
    await store.reserve(input);
    for (const sql of [
      'UPDATE evidence_artifacts SET plaintext_digest = $2 WHERE id = $1',
      "UPDATE evidence_artifacts SET expires_at = expires_at + interval '1 day' WHERE id = $1",
      'DELETE FROM evidence_artifacts WHERE id = $1',
    ]) {
      await expect(
        database.transaction(a, (queries) =>
          queries.query(
            sql,
            sql.includes('$2') ? [input.artifactId, 'd'.repeat(64)] : [input.artifactId],
          ),
        ),
      ).rejects.toThrow();
    }
    await expect(
      database.transaction(a, (queries) =>
        queries.query(
          `INSERT INTO evidence_artifacts
       (id,tenant_id,review_run_id,head_sha,plaintext_digest,plaintext_bytes,expires_at,status,cipher_digest)
       VALUES ($1,$2,$3,$4,$5,32,$6,'ready',$7)`,
          [randomUUID(), a, runA, head, digest, expiry, cipherDigest],
        ),
      ),
    ).rejects.toThrow();
    expect((await store.find(input))?.status).toBe('pending');
  });

  it('rejects invalid inputs before writes and snapshots accepted mutable arguments', async () => {
    for (const change of [
      { tenantId: 'bad' },
      { artifactId: '../another-tenant' },
      { headSha: 'A'.repeat(40) },
      { plaintextDigest: 'bad' },
      { plaintextBytes: 0 },
      { plaintextBytes: 4194305 },
      { expiresAt: '2030-01-01' },
      { expiresAt: 'invalid' },
    ])
      await expect(store.reserve(reservation(change))).rejects.toMatchObject({ reason: 'invalid' });
    const input = reservation();
    const original = { ...input };
    const pending = store.reserve(input);
    input.tenantId = b;
    input.plaintextDigest = 'f'.repeat(64);
    expect(await pending).toEqual({ ...original, status: 'pending', cipherDigest: null });
  });

  it('cancellation before checkout leaves no metadata and sanitized database failures', async () => {
    const input = reservation();
    await expect(store.reserve(input, AbortSignal.abort())).rejects.toMatchObject({
      reason: 'unavailable',
    });
    expect(await store.find(input)).toBeUndefined();
    const unsafe = createEvidenceMetadataStore({
      transaction: async () => {
        throw new Error('postgres://secret:password@source-code');
      },
      close: async () => {},
    });
    await expect(unsafe.reserve(input)).rejects.toThrow('Evidence metadata unavailable');
  });
});
