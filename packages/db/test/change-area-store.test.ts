import { describe, expect, it } from 'vitest';
import type { QueryResult, QueryResultRow } from 'pg';
import {
  ChangeAreaStoreError,
  openChangeAreaStore,
  snapshotChangedPaths,
} from '../src/change-area-store.js';
import {
  TenantDatabaseError,
  type TenantDatabase,
  type TenantQueries,
} from '../src/tenant-database.js';

const tenantId = '11111111-1111-4111-8111-111111111111';
const runId = '22222222-2222-4222-8222-222222222222';
const head = 'a'.repeat(40);
const snapshotId = '55555555-5555-4555-8555-555555555555';

interface StoredRow {
  snapshot_id: string;
  head_sha: string;
  classification: unknown;
  classification_digest: string;
}

/** In-memory stand-in for the tenant transaction; not PostgreSQL evidence. */
function fakeDatabase(
  files: unknown,
  options: {
    runHead?: string;
    snapshotId?: unknown;
    provenance?: { capture_document: unknown; capture_content_hash: unknown };
  } = {},
) {
  const stored = new Map<string, StoredRow>();
  const calls: string[] = [];
  const inputs: { sql: string; values: unknown[] }[] = [];
  function result<R extends QueryResultRow>(rows: R[], rowCount = rows.length): QueryResult<R> {
    return { rows, rowCount, command: '', oid: 0, fields: [] };
  }
  const queries: TenantQueries = {
    async query<R extends QueryResultRow>(sql: string, values: unknown[] = []) {
      calls.push(sql.trim().split(/\s+/)[0]!);
      inputs.push({ sql, values: [...values] });
      if (sql.includes('FROM review_runs r')) {
        const exists = values[0] === runId && values[2] === (options.runHead ?? head);
        return result(
          (exists
            ? [
                {
                  head_sha: head,
                  snapshot_id: Object.hasOwn(options, 'snapshotId')
                    ? options.snapshotId
                    : snapshotId,
                  files,
                  // Synthetic stand-in: database capture constraints are covered
                  // separately by owned PostgreSQL tests, not reproduced here.
                  ...(options.provenance ?? {
                    capture_document: '{"synthetic":"retained capture"}',
                    capture_content_hash: 'b'.repeat(64),
                  }),
                },
              ]
            : []) as unknown as R[],
        );
      }
      if (sql.includes('INSERT INTO review_run_change_areas')) {
        const key = `${String(values[0])}:${String(values[1])}`;
        if (stored.has(key)) return result([] as R[], 0);
        // Mirror jsonb: the stored document is re-parsed, not the caller's object.
        stored.set(key, {
          snapshot_id: values[6] as string,
          head_sha: values[2] as string,
          classification: JSON.parse(values[4] as string),
          classification_digest: values[5] as string,
        });
        return result([] as R[], 1);
      }
      if (sql.includes('FROM review_run_change_areas')) {
        const row = stored.get(`${String(values[0])}:${String(values[1])}`);
        return result((row ? [row] : []) as unknown as R[]);
      }
      throw new Error(`unexpected query ${sql}`);
    },
  };
  const database: TenantDatabase = {
    async transaction(tenant, operation) {
      expect(tenant).toBe(tenantId);
      // Like the real TenantDatabase, any failed operation surfaces as unavailable.
      try {
        return await operation(queries);
      } catch {
        throw new TenantDatabaseError('unavailable');
      }
    },
    async close() {},
  };
  return { database, stored, calls, inputs };
}

const request = { tenantId, runId, expectedHeadSha: head };

function pauseQuery(database: TenantDatabase, fragment: string) {
  let reached!: () => void;
  let release!: () => void;
  const paused = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const wrapper: TenantDatabase = {
    transaction(tenant, operation, signal) {
      return database.transaction(
        tenant,
        (queries) =>
          operation({
            async query<R extends QueryResultRow>(sql: string, values?: unknown[]) {
              const result = await queries.query<R>(sql, values);
              if (sql.includes(fragment)) {
                reached();
                await released;
              }
              return result;
            },
          }),
        signal,
      );
    },
    close: () => database.close(),
  };
  return { database: wrapper, paused, release };
}

describe('change-area store', () => {
  it.each(['FROM review_runs r', 'INSERT INTO review_run_change_areas'])(
    'owns request identity across the %s await',
    async (fragment) => {
      const fake = fakeDatabase([{ filename: 'docs/a.md' }]);
      const boundary = pauseQuery(fake.database, fragment);
      const caller = { ...request };
      const pending = openChangeAreaStore(boundary.database).record(caller);
      await boundary.paused;
      caller.tenantId = '33333333-3333-4333-8333-333333333333';
      caller.runId = '44444444-4444-4444-8444-444444444444';
      caller.expectedHeadSha = 'c'.repeat(40);
      boundary.release();
      expect(await pending).toMatchObject({ runId, headSha: head });
      expect([...fake.stored.keys()]).toEqual([`${tenantId}:${runId}`]);
      expect(
        fake.inputs.find((entry) => entry.sql.includes('INSERT INTO'))?.values.slice(0, 2),
      ).toEqual([tenantId, runId]);
    },
  );

  it('owns read identity and expected head across the retained-row query await', async () => {
    const fake = fakeDatabase([{ filename: 'docs/a.md' }]);
    const first = await openChangeAreaStore(fake.database).record(request);
    const boundary = pauseQuery(fake.database, 'FROM review_run_change_areas');
    const caller = { ...request };
    const pending = openChangeAreaStore(boundary.database).read(caller);
    await boundary.paused;
    caller.runId = '44444444-4444-4444-8444-444444444444';
    caller.expectedHeadSha = 'c'.repeat(40);
    boundary.release();
    expect(await pending).toEqual({ ...first, replayed: true });
  });

  it('records the classification derived from the run snapshot, then replays it', async () => {
    const files = [
      { filename: 'docs/a.md', status: 'modified' },
      { filename: 'src/new.ts', previousFilename: 'src/auth/old.ts', status: 'renamed' },
    ];
    const fake = fakeDatabase(files);
    const store = openChangeAreaStore(fake.database);

    const first = await store.record(request);
    expect(first.replayed).toBe(false);
    expect(first.headSha).toBe(head);
    expect(first.classificationDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(first.classification.files).toEqual([
      { path: 'docs/a.md', areas: ['documentation'] },
      { path: 'src/auth/old.ts', areas: ['auth-security', 'source'] },
      { path: 'src/new.ts', areas: ['source'] },
    ]);

    const second = await store.record(request);
    expect(second).toEqual({ ...first, replayed: true });
    expect(fake.stored.size).toBe(1);
    expect(await store.read(request)).toEqual({ ...first, replayed: true });
  });

  it('reports a missing run and returns nothing before recording', async () => {
    const store = openChangeAreaStore(fakeDatabase([]).database);
    expect(await store.read(request)).toBeUndefined();
    await expect(store.record({ ...request, expectedHeadSha: 'b'.repeat(40) })).rejects.toThrow(
      new ChangeAreaStoreError('missing_run'),
    );
  });

  it.each([
    ['legacy snapshot', null, null],
    ['missing document', undefined, 'b'.repeat(64)],
    ['empty document', '', 'b'.repeat(64)],
    ['non-text document', {}, 'b'.repeat(64)],
    ['missing hash', '{"synthetic":"capture"}', null],
    ['malformed hash', '{"synthetic":"capture"}', 'invalid'],
  ])('refuses %s provenance before recording any classification', async (_name, document, hash) => {
    const fake = fakeDatabase([{ filename: 'src/a.ts' }], {
      provenance: { capture_document: document, capture_content_hash: hash },
    });
    await expect(openChangeAreaStore(fake.database).record(request)).rejects.toMatchObject({
      reason: 'invalid_snapshot',
    });
    expect(fake.stored.size).toBe(0);
    expect(fake.calls).toEqual(['SELECT']);
  });

  it('rejects malformed requests before opening a transaction', async () => {
    const fake = fakeDatabase([]);
    const store = openChangeAreaStore(fake.database);
    for (const bad of [
      { ...request, tenantId: 'tenant' },
      { ...request, runId: 'run' },
      { ...request, expectedHeadSha: 'A'.repeat(40) },
    ]) {
      await expect(store.record(bad)).rejects.toMatchObject({ reason: 'invalid_input' });
      await expect(store.read(bad)).rejects.toMatchObject({ reason: 'invalid_input' });
    }
    expect(fake.calls).toEqual([]);
  });

  it('refuses a stored record that differs from the snapshot or was altered', async () => {
    const fake = fakeDatabase([{ filename: 'src/a.ts' }]);
    const store = openChangeAreaStore(fake.database);
    await store.record(request);
    const row = fake.stored.get(`${tenantId}:${runId}`)!;

    fake.stored.set(`${tenantId}:${runId}`, { ...row, classification_digest: '0'.repeat(64) });
    await expect(store.record(request)).rejects.toMatchObject({ reason: 'conflict' });
    await expect(store.read(request)).rejects.toMatchObject({ reason: 'conflict' });

    fake.stored.set(`${tenantId}:${runId}`, {
      ...row,
      classification: { taxonomyVersion: 'ctr-areas-v1', files: [], areas: [{ area: 'api' }] },
    });
    await expect(store.read(request)).rejects.toMatchObject({ reason: 'conflict' });

    fake.stored.set(`${tenantId}:${runId}`, { ...row, head_sha: 'c'.repeat(40) });
    await expect(store.read(request)).rejects.toMatchObject({ reason: 'conflict' });

    fake.stored.set(`${tenantId}:${runId}`, { ...row, snapshot_id: 'invalid' });
    await expect(store.read(request)).rejects.toMatchObject({ reason: 'conflict' });

    fake.stored.set(`${tenantId}:${runId}`, {
      ...row,
      snapshot_id: '66666666-6666-4666-8666-666666666666',
    });
    await expect(store.record(request)).rejects.toMatchObject({ reason: 'conflict' });
  });

  it.each([undefined, null, 'invalid'])(
    'refuses invalid selected snapshot identity %s',
    async (value) => {
      const fake = fakeDatabase([{ filename: 'src/a.ts' }], { snapshotId: value });
      await expect(openChangeAreaStore(fake.database).record(request)).rejects.toMatchObject({
        reason: 'invalid_snapshot',
      });
      expect(fake.stored.size).toBe(0);
    },
  );

  it.each([
    ['a non-array file list', { filename: 'a.ts' }],
    ['a non-object file', ['a.ts']],
    ['a file without a path', [{ status: 'added' }]],
    ['an empty previous path', [{ filename: 'a.ts', previousFilename: '' }]],
    ['a traversal path', [{ filename: '../a.ts' }]],
    ['an absolute path', [{ path: '/etc/passwd' }]],
  ])('fails closed on a snapshot with %s', async (_name, files) => {
    const fake = fakeDatabase(files);
    await expect(openChangeAreaStore(fake.database).record(request)).rejects.toMatchObject({
      reason: 'invalid_snapshot',
    });
    expect(fake.stored.size).toBe(0);
  });

  it('extracts current and previous paths, accepting the legacy path field', () => {
    expect(
      snapshotChangedPaths([{ path: 'legacy.ts' }, { filename: 'b.ts', previousFilename: 'a.ts' }]),
    ).toEqual(['legacy.ts', 'b.ts', 'a.ts']);
  });
});
