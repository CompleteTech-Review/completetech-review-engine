import type { QueryResult, QueryResultRow } from 'pg';
import { describe, expect, it } from 'vitest';
import { createDerivedContextLineageWriter } from '../src/derived-context-lineage.js';
import { createDerivedContextReadbackReader } from '../src/derived-context-readback.js';
import type { TenantDatabase, TenantQueries } from '../src/tenant-database.js';

const tenantId = '11111111-1111-4111-8111-111111111111';
const runId = '22222222-2222-4222-8222-222222222222';
const parentId = '33333333-3333-4333-8333-333333333333';
const id = '44444444-4444-4444-8444-444444444444';
const headSha = 'a'.repeat(40);
const digest = 'c4cc90ed3d26f12d4b08a75140970a7904035c31cbb4515a83f19b9003c00d1d';
const identity = {
  repository_id: '55555555-5555-4555-8555-555555555555',
  pull_request_id: '66666666-6666-4666-8666-666666666666',
  pull_request_number: 7,
  commit_snapshot_id: '77777777-7777-4777-8777-777777777777',
};

function result<R extends QueryResultRow>(rows: R[]): QueryResult<R> {
  return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

function genericResult<R extends QueryResultRow>(rows: QueryResultRow[]): QueryResult<R> {
  return result(rows as R[]);
}

function controlledDatabase(query: TenantQueries['query']): {
  database: TenantDatabase;
  admitted: ReturnType<typeof deferred>;
  release: ReturnType<typeof deferred>;
  calls: Array<{ sql: string; values: unknown[] }>;
} {
  const admitted = deferred();
  const release = deferred();
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const queries: TenantQueries = {
    async query<R extends QueryResultRow>(sql: string, values: unknown[] = []) {
      calls.push({ sql, values });
      return query<R>(sql, values);
    },
  };
  return {
    admitted,
    release,
    calls,
    database: {
      async transaction(_tenant, operation) {
        admitted.resolve();
        await release.promise;
        return operation(queries);
      },
      async close() {},
    },
  };
}

function storedRow(contentHash: string, snapshotId = id, storedParentId = parentId) {
  return {
    id: snapshotId,
    tenant_id: tenantId,
    review_run_id: runId,
    head_sha: headSha,
    parent_id: storedParentId,
    ...identity,
    content_hash: contentHash,
  };
}

describe('derived context byte ownership', () => {
  it('hashes only a nonzero-offset multibyte view and keeps it through write admission', async () => {
    const backing = new TextEncoder().encode('A€Z');
    const view = new Uint8Array(backing.buffer, 1, 3);
    const controlled = controlledDatabase(async <R extends QueryResultRow>(sql: string) => {
      if (sql.startsWith('SELECT c.repository_id')) return genericResult<R>([{ ...identity }]);
      if (sql.startsWith('SELECT id::text')) return genericResult<R>([storedRow(digest)]);
      return genericResult<R>([]);
    });
    const write = createDerivedContextLineageWriter(controlled.database).write({
      tenantId,
      runId,
      headSha,
      parentId,
      id,
      encodedBytes: view,
    });
    await controlled.admitted.promise;
    backing.fill(0x78);
    controlled.release.resolve();

    await expect(write).resolves.toEqual({ id, contentHash: digest });
    expect(controlled.calls[1]?.values?.[9]).toBe(digest);
    expect(controlled.calls.some(({ values }) => values.includes(view))).toBe(false);
  });

  it('retains readback verification of the original view across transaction admission', async () => {
    const backing = new TextEncoder().encode('A€Z');
    const view = new Uint8Array(backing.buffer, 1, 3);
    const controlled = controlledDatabase(async <R extends QueryResultRow>() =>
      genericResult<R>([storedRow(digest)]),
    );
    const read = createDerivedContextReadbackReader(controlled.database).read({
      tenantId,
      runId,
      headSha,
      id,
      expectedParentId: parentId,
      encodedBytes: view,
    });
    await controlled.admitted.promise;
    backing.fill(0x78);
    controlled.release.resolve();

    await expect(read).resolves.toMatchObject({ id, parentId, contentHash: digest });
    expect(controlled.calls[0]?.values).toEqual([id, tenantId, runId, headSha, parentId, digest]);
  });

  it('accepts exactly four MiB and rejects one byte above and empty without a transaction', async () => {
    const maximumDigest = 'bb9f8df61474d25e71fa00722318cd387396ca1736605e1248821cc0de3d3af8';
    const calls: Array<{ sql: string; values: unknown[] }> = [];
    let transactions = 0;
    const database: TenantDatabase = {
      async transaction(_tenant, operation) {
        transactions += 1;
        return operation({
          async query<R extends QueryResultRow>(sql: string, values: unknown[] = []) {
            calls.push({ sql, values });
            if (sql.startsWith('SELECT c.repository_id'))
              return genericResult<R>([{ ...identity }]);
            if (sql.startsWith('INSERT')) return genericResult<R>([]);
            return genericResult<R>([storedRow(maximumDigest)]);
          },
        });
      },
      async close() {},
    };
    const writer = createDerivedContextLineageWriter(database);
    const reader = createDerivedContextReadbackReader(database);
    const max = new Uint8Array(4 * 1024 * 1024);
    const common = { tenantId, runId, headSha, parentId, id };

    await expect(writer.write({ ...common, encodedBytes: max })).resolves.toEqual({
      id,
      contentHash: maximumDigest,
    });
    await expect(
      reader.read({ ...common, expectedParentId: parentId, encodedBytes: max }),
    ).resolves.toMatchObject({ contentHash: maximumDigest });
    expect(
      calls.filter(({ values }) => values.length === 10).map(({ values }) => values[9]),
    ).toEqual([maximumDigest]);
    for (const bytes of [new Uint8Array(0), new Uint8Array(4 * 1024 * 1024 + 1)]) {
      await expect(writer.write({ ...common, encodedBytes: bytes })).rejects.toThrow(
        'Derived context lineage unavailable',
      );
      await expect(
        reader.read({ ...common, expectedParentId: parentId, encodedBytes: bytes }),
      ).rejects.toThrow('Derived context readback unavailable');
    }
    expect(transactions).toBe(2);
  });

  it('uses identical content digests for distinct parent identities and supports empty views as invalid', async () => {
    const otherParent = '88888888-8888-4888-8888-888888888888';
    const queries: Array<{ sql: string; values: unknown[] }> = [];
    let selectedParent = parentId;
    const database: TenantDatabase = {
      async transaction(_tenant, operation) {
        return operation({
          async query<R extends QueryResultRow>(sql: string, values: unknown[] = []) {
            queries.push({ sql, values });
            if (sql.startsWith('SELECT c.repository_id'))
              return genericResult<R>([{ ...identity }]);
            if (sql.startsWith('INSERT')) selectedParent = String(values[4]);
            return genericResult<R>([storedRow(digest, id, selectedParent)]);
          },
        });
      },
      async close() {},
    };
    const bytes = new TextEncoder().encode('A€Z').subarray(1, 4);
    const writer = createDerivedContextLineageWriter(database);
    await writer.write({ tenantId, runId, headSha, parentId, id, encodedBytes: bytes });
    await writer.write({
      tenantId,
      runId,
      headSha,
      parentId: otherParent,
      id,
      encodedBytes: bytes,
    });
    expect(
      queries.filter(({ sql }) => sql.startsWith('INSERT')).map(({ values }) => values[9]),
    ).toEqual([digest, digest]);
    expect(
      queries
        .filter(({ sql }) => sql.includes('FROM context_snapshots c'))
        .map(({ values }) => values[0]),
    ).toEqual([parentId, otherParent]);
  });

  it('returns a generic error on cancellation during readback and never sends plaintext', async () => {
    const enteredQuery = deferred();
    const finishQuery = deferred();
    const controlled = controlledDatabase(async <R extends QueryResultRow>() => {
      enteredQuery.resolve();
      await finishQuery.promise;
      return genericResult<R>([
        storedRow('54101b3d2d2235fffc12ecce6056358d802a9f249d660e18d3c3d29c24cb6f41'),
      ]);
    });
    const controller = new AbortController();
    const read = createDerivedContextReadbackReader(controlled.database).read(
      {
        tenantId,
        runId,
        headSha,
        id,
        expectedParentId: parentId,
        encodedBytes: new TextEncoder().encode('sensitive plaintext'),
      },
      controller.signal,
    );
    await controlled.admitted.promise;
    controlled.release.resolve();
    await enteredQuery.promise;
    controller.abort();
    finishQuery.resolve();

    await expect(read).rejects.toThrow('Derived context readback unavailable');
    expect(JSON.stringify(controlled.calls)).not.toContain('sensitive plaintext');
    expect(controlled.calls[0]?.values).toEqual([
      id,
      tenantId,
      runId,
      headSha,
      parentId,
      '54101b3d2d2235fffc12ecce6056358d802a9f249d660e18d3c3d29c24cb6f41',
    ]);
  });
});
