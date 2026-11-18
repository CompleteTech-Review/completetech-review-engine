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

interface StoredRow {
  head_sha: string;
  classification: unknown;
  classification_digest: string;
}

/** In-memory stand-in for the tenant transaction; not PostgreSQL evidence. */
function fakeDatabase(
  files: unknown,
  options: {
    runHead?: string;
    provenance?: { capture_document: unknown; capture_content_hash: unknown };
  } = {},
) {
  const stored = new Map<string, StoredRow>();
  const calls: string[] = [];
  function result<R extends QueryResultRow>(rows: R[], rowCount = rows.length): QueryResult<R> {
    return { rows, rowCount, command: '', oid: 0, fields: [] };
  }
  const queries: TenantQueries = {
    async query<R extends QueryResultRow>(sql: string, values: unknown[] = []) {
      calls.push(sql.trim().split(/\s+/)[0]!);
      if (sql.includes('FROM review_runs r')) {
        const exists = values[0] === runId && values[2] === (options.runHead ?? head);
        return result(
          (exists
            ? [
                {
                  head_sha: head,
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
  return { database, stored, calls };
}

const request = { tenantId, runId, expectedHeadSha: head };

describe('change-area store', () => {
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
  });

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
