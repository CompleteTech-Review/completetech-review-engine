import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createDerivedContextChainReadbackReader } from '../src/derived-context-chain-readback.js';
import type { QueryResult, QueryResultRow } from 'pg';
import type { TenantDatabase, TenantQueries } from '../src/tenant-database.js';

interface SnapshotRecord {
  id: string;
  tenant_id: string;
  review_run_id: string;
  head_sha: string;
  parent_id: string | null;
  repository_id: string;
  pull_request_id: string;
  pull_request_number: number;
  commit_snapshot_id: string;
  content_hash: string;
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function createLocalDatabase(
  records: SnapshotRecord[],
  options: {
    onTransaction?: (callIndex: number, tenantId: string, signal?: AbortSignal) => void;
    onAfterQuery?: (callIndex: number) => void;
    failOnCall?: number;
  } = {},
) {
  const queries: Array<{ sql: string; params: readonly unknown[] }> = [];
  const signals: Array<AbortSignal | undefined> = [];
  let callIndex = 0;

  const database: TenantDatabase = {
    async transaction<T>(
      tenantId: string,
      operation: (queryable: TenantQueries) => Promise<T>,
      signal?: AbortSignal,
    ): Promise<T> {
      const current = callIndex;
      callIndex += 1;
      signals.push(signal);
      signal?.throwIfAborted();
      options.onTransaction?.(current, tenantId, signal);
      if (options.failOnCall === current) {
        throw new Error('simulated database error with sensitive-detail');
      }
      signal?.throwIfAborted();
      return operation({
        async query<R extends QueryResultRow = QueryResultRow>(
          sql: string,
          values: unknown[] = [],
        ): Promise<QueryResult<R>> {
          queries.push({ sql, params: values });
          expect(sql.trimStart().startsWith('SELECT')).toBe(true);
          const [id, rowTenantId, runId, headSha, parentId, contentHash] = values;
          const rows = records.filter(
            (r) =>
              r.tenant_id === tenantId &&
              r.id === id &&
              r.tenant_id === rowTenantId &&
              r.review_run_id === runId &&
              r.head_sha === headSha &&
              r.parent_id === parentId &&
              r.content_hash === contentHash,
          );
          const result: QueryResult<R> = {
            command: 'SELECT',
            oid: 0,
            fields: [],
            rows: rows.map((r) => ({ ...r })) as unknown as R[],
            rowCount: rows.length,
          };
          options.onAfterQuery?.(current);
          return result;
        },
      });
    },
    async close() {},
  };

  return { database, queries, signals };
}

function makeFixture() {
  const tenantId = randomUUID();
  const runId = randomUUID();
  const headSha = 'a'.repeat(40);
  const repositoryId = randomUUID();
  const pullRequestId = randomUUID();
  const pullRequestNumber = 17;
  const commitSnapshotId = randomUUID();
  const rootId = randomUUID();
  const otherRootId = randomUUID();

  const gen1Id = randomUUID();
  const gen1Bytes = Buffer.from('generation-1-secret-payload');
  const gen1SiblingId = randomUUID();
  const gen1SiblingBytes = Buffer.from('generation-1-sibling-payload');
  const gen2Id = randomUUID();
  const gen2Bytes = Buffer.from('generation-2-secret-payload');
  const gen2SiblingId = randomUUID();
  const gen2SiblingBytes = Buffer.from('generation-2-sibling-payload');

  const records: SnapshotRecord[] = [
    {
      id: gen1Id,
      tenant_id: tenantId,
      review_run_id: runId,
      head_sha: headSha,
      parent_id: rootId,
      repository_id: repositoryId,
      pull_request_id: pullRequestId,
      pull_request_number: pullRequestNumber,
      commit_snapshot_id: commitSnapshotId,
      content_hash: sha256(gen1Bytes),
    },
    {
      id: gen1SiblingId,
      tenant_id: tenantId,
      review_run_id: runId,
      head_sha: headSha,
      parent_id: rootId,
      repository_id: repositoryId,
      pull_request_id: pullRequestId,
      pull_request_number: pullRequestNumber,
      commit_snapshot_id: commitSnapshotId,
      content_hash: sha256(gen1SiblingBytes),
    },
    {
      id: gen2Id,
      tenant_id: tenantId,
      review_run_id: runId,
      head_sha: headSha,
      parent_id: gen1Id,
      repository_id: repositoryId,
      pull_request_id: pullRequestId,
      pull_request_number: pullRequestNumber,
      commit_snapshot_id: commitSnapshotId,
      content_hash: sha256(gen2Bytes),
    },
    {
      id: gen2SiblingId,
      tenant_id: tenantId,
      review_run_id: runId,
      head_sha: headSha,
      parent_id: gen1SiblingId,
      repository_id: repositoryId,
      pull_request_id: pullRequestId,
      pull_request_number: pullRequestNumber,
      commit_snapshot_id: commitSnapshotId,
      content_hash: sha256(gen2SiblingBytes),
    },
  ];

  return {
    tenantId,
    runId,
    headSha,
    repositoryId,
    pullRequestId,
    pullRequestNumber,
    commitSnapshotId,
    rootId,
    otherRootId,
    gen1Id,
    gen1Bytes,
    gen1SiblingId,
    gen1SiblingBytes,
    gen2Id,
    gen2Bytes,
    gen2SiblingId,
    gen2SiblingBytes,
    records,
  };
}

describe('derived context chain readback', () => {
  it('verifies two generations back to the supplied root and returns only frozen metadata', async () => {
    const f = makeFixture();
    const db = createLocalDatabase(f.records);
    const reader = createDerivedContextChainReadbackReader(db.database);

    const verified = await reader.read({
      tenantId: f.tenantId,
      runId: f.runId,
      headSha: f.headSha,
      rootId: f.rootId,
      chain: [
        { id: f.gen1Id, encodedBytes: Buffer.from(f.gen1Bytes) },
        { id: f.gen2Id, encodedBytes: Buffer.from(f.gen2Bytes) },
      ],
    });

    expect(db.queries).toHaveLength(2);
    expect(verified).toEqual({
      tenantId: f.tenantId,
      runId: f.runId,
      headSha: f.headSha,
      rootId: f.rootId,
      repositoryId: f.repositoryId,
      pullRequestId: f.pullRequestId,
      pullRequestNumber: f.pullRequestNumber,
      commitSnapshotId: f.commitSnapshotId,
      snapshots: [
        {
          id: f.gen1Id,
          tenantId: f.tenantId,
          runId: f.runId,
          headSha: f.headSha,
          parentId: f.rootId,
          repositoryId: f.repositoryId,
          pullRequestId: f.pullRequestId,
          pullRequestNumber: f.pullRequestNumber,
          commitSnapshotId: f.commitSnapshotId,
          contentHash: sha256(f.gen1Bytes),
        },
        {
          id: f.gen2Id,
          tenantId: f.tenantId,
          runId: f.runId,
          headSha: f.headSha,
          parentId: f.gen1Id,
          repositoryId: f.repositoryId,
          pullRequestId: f.pullRequestId,
          pullRequestNumber: f.pullRequestNumber,
          commitSnapshotId: f.commitSnapshotId,
          contentHash: sha256(f.gen2Bytes),
        },
      ],
    });
    expect(Object.isFrozen(verified)).toBe(true);
    expect(Object.isFrozen(verified.snapshots)).toBe(true);
    expect(JSON.stringify(verified)).not.toContain('secret-payload');
  });

  it('rejects a sibling substituted midway with a bounded failure', async () => {
    const f = makeFixture();
    const db = createLocalDatabase(f.records);
    const reader = createDerivedContextChainReadbackReader(db.database);

    await expect(
      reader.read({
        tenantId: f.tenantId,
        runId: f.runId,
        headSha: f.headSha,
        rootId: f.rootId,
        chain: [
          { id: f.gen1Id, encodedBytes: Buffer.from(f.gen1Bytes) },
          { id: f.gen2SiblingId, encodedBytes: Buffer.from(f.gen2SiblingBytes) },
        ],
      }),
    ).rejects.toThrow(/^Derived context chain readback unavailable$/);
    expect(db.queries).toHaveLength(2);
  });

  it('rejects swapped bytes across generations', async () => {
    const f = makeFixture();
    const db = createLocalDatabase(f.records);
    const reader = createDerivedContextChainReadbackReader(db.database);

    await expect(
      reader.read({
        tenantId: f.tenantId,
        runId: f.runId,
        headSha: f.headSha,
        rootId: f.rootId,
        chain: [
          { id: f.gen1Id, encodedBytes: Buffer.from(f.gen2Bytes) },
          { id: f.gen2Id, encodedBytes: Buffer.from(f.gen1Bytes) },
        ],
      }),
    ).rejects.toThrow(/^Derived context chain readback unavailable$/);
    expect(db.queries).toHaveLength(1);
  });

  it('rejects repeated snapshot IDs and root ID reused in chain before querying', async () => {
    const f = makeFixture();
    const db = createLocalDatabase(f.records);
    const reader = createDerivedContextChainReadbackReader(db.database);

    await expect(
      reader.read({
        tenantId: f.tenantId,
        runId: f.runId,
        headSha: f.headSha,
        rootId: f.rootId,
        chain: [
          { id: f.gen1Id, encodedBytes: Buffer.from(f.gen1Bytes) },
          { id: f.gen1Id, encodedBytes: Buffer.from(f.gen1Bytes) },
        ],
      }),
    ).rejects.toThrow(/^Derived context chain readback unavailable$/);

    await expect(
      reader.read({
        tenantId: f.tenantId,
        runId: f.runId,
        headSha: f.headSha,
        rootId: f.rootId,
        chain: [{ id: f.rootId, encodedBytes: Buffer.from(f.gen1Bytes) }],
      }),
    ).rejects.toThrow(/^Derived context chain readback unavailable$/);

    expect(db.queries).toHaveLength(0);
  });

  it('rejects a wrong root', async () => {
    const f = makeFixture();
    const db = createLocalDatabase(f.records);
    const reader = createDerivedContextChainReadbackReader(db.database);

    await expect(
      reader.read({
        tenantId: f.tenantId,
        runId: f.runId,
        headSha: f.headSha,
        rootId: f.otherRootId,
        chain: [
          { id: f.gen1Id, encodedBytes: Buffer.from(f.gen1Bytes) },
          { id: f.gen2Id, encodedBytes: Buffer.from(f.gen2Bytes) },
        ],
      }),
    ).rejects.toThrow(/^Derived context chain readback unavailable$/);
    expect(db.queries).toHaveLength(1);
  });

  it('propagates pre-aborted and mid-chain cancellation', async () => {
    const f = makeFixture();
    const preAborted = new AbortController();
    preAborted.abort();
    const preDb = createLocalDatabase(f.records);
    const preReader = createDerivedContextChainReadbackReader(preDb.database);

    await expect(
      preReader.read(
        {
          tenantId: f.tenantId,
          runId: f.runId,
          headSha: f.headSha,
          rootId: f.rootId,
          chain: [
            { id: f.gen1Id, encodedBytes: Buffer.from(f.gen1Bytes) },
            { id: f.gen2Id, encodedBytes: Buffer.from(f.gen2Bytes) },
          ],
        },
        preAborted.signal,
      ),
    ).rejects.toThrow(/^Derived context chain readback unavailable$/);
    expect(preDb.queries).toHaveLength(0);

    const midAbort = new AbortController();
    const midDb = createLocalDatabase(f.records, {
      onAfterQuery(index) {
        if (index === 0) {
          midAbort.abort();
        }
      },
    });
    const midReader = createDerivedContextChainReadbackReader(midDb.database);

    await expect(
      midReader.read(
        {
          tenantId: f.tenantId,
          runId: f.runId,
          headSha: f.headSha,
          rootId: f.rootId,
          chain: [
            { id: f.gen1Id, encodedBytes: Buffer.from(f.gen1Bytes) },
            { id: f.gen2Id, encodedBytes: Buffer.from(f.gen2Bytes) },
          ],
        },
        midAbort.signal,
      ),
    ).rejects.toThrow(/^Derived context chain readback unavailable$/);
    expect(midDb.signals[0]).toBe(midAbort.signal);
    expect(midDb.queries).toHaveLength(1);
  });

  it('copies caller inputs before awaiting so later mutations cannot alter verification', async () => {
    const f = makeFixture();
    const mutableGen1Bytes = Buffer.from(f.gen1Bytes);
    const mutableGen2Bytes = Buffer.from(f.gen2Bytes);
    const mutableNode2 = { id: f.gen2Id, encodedBytes: mutableGen2Bytes };
    const mutableChain = [{ id: f.gen1Id, encodedBytes: mutableGen1Bytes }, mutableNode2];

    const db = createLocalDatabase(f.records, {
      onTransaction(index) {
        if (index === 0) {
          mutableGen1Bytes.fill(0);
          mutableGen2Bytes.fill(0);
          mutableNode2.id = f.gen2SiblingId;
          mutableChain.pop();
        }
      },
    });
    const reader = createDerivedContextChainReadbackReader(db.database);

    const verified = await reader.read({
      tenantId: f.tenantId,
      runId: f.runId,
      headSha: f.headSha,
      rootId: f.rootId,
      chain: mutableChain,
    });

    expect(verified.snapshots.map((s) => s.id)).toEqual([f.gen1Id, f.gen2Id]);
    expect(verified.snapshots[1]?.contentHash).toBe(sha256(f.gen2Bytes));
  });

  it('rejects inconsistent repository, pull request, or commit snapshot across generations', async () => {
    const f = makeFixture();
    const variants: Array<Partial<SnapshotRecord>> = [
      { repository_id: randomUUID() },
      { pull_request_id: randomUUID() },
      { pull_request_number: f.pullRequestNumber + 1 },
      { commit_snapshot_id: randomUUID() },
    ];

    for (const override of variants) {
      const records = f.records.map((r) => (r.id === f.gen2Id ? { ...r, ...override } : r));
      const db = createLocalDatabase(records);
      const reader = createDerivedContextChainReadbackReader(db.database);

      await expect(
        reader.read({
          tenantId: f.tenantId,
          runId: f.runId,
          headSha: f.headSha,
          rootId: f.rootId,
          chain: [
            { id: f.gen1Id, encodedBytes: Buffer.from(f.gen1Bytes) },
            { id: f.gen2Id, encodedBytes: Buffer.from(f.gen2Bytes) },
          ],
        }),
      ).rejects.toThrow(/^Derived context chain readback unavailable$/);
    }
  });

  it('rejects empty, oversized, malformed, and failing database reads with the generic error', async () => {
    const f = makeFixture();
    const db = createLocalDatabase(f.records);
    const reader = createDerivedContextChainReadbackReader(db.database);

    const overLimitChain = Array.from({ length: 65 }, () => ({
      id: randomUUID(),
      encodedBytes: Buffer.from('x'),
    }));

    for (const bad of [
      {
        tenantId: f.tenantId,
        runId: f.runId,
        headSha: f.headSha,
        rootId: f.rootId,
        chain: [],
      },
      {
        tenantId: f.tenantId,
        runId: f.runId,
        headSha: f.headSha,
        rootId: f.rootId,
        chain: overLimitChain,
      },
      {
        tenantId: 'not-a-uuid',
        runId: f.runId,
        headSha: f.headSha,
        rootId: f.rootId,
        chain: [{ id: f.gen1Id, encodedBytes: Buffer.from(f.gen1Bytes) }],
      },
      {
        tenantId: f.tenantId,
        runId: f.runId,
        headSha: 'bad-sha',
        rootId: f.rootId,
        chain: [{ id: f.gen1Id, encodedBytes: Buffer.from(f.gen1Bytes) }],
      },
      {
        tenantId: f.tenantId,
        runId: f.runId,
        headSha: f.headSha,
        rootId: f.rootId,
        chain: [{ id: f.gen1Id, encodedBytes: Buffer.alloc(0) }],
      },
    ]) {
      await expect(reader.read(bad)).rejects.toThrow(
        /^Derived context chain readback unavailable$/,
      );
    }
    expect(db.queries).toHaveLength(0);

    const failingDb = createLocalDatabase(f.records, { failOnCall: 1 });
    await expect(
      createDerivedContextChainReadbackReader(failingDb.database).read({
        tenantId: f.tenantId,
        runId: f.runId,
        headSha: f.headSha,
        rootId: f.rootId,
        chain: [
          { id: f.gen1Id, encodedBytes: Buffer.from(f.gen1Bytes) },
          { id: f.gen2Id, encodedBytes: Buffer.from(f.gen2Bytes) },
        ],
      }),
    ).rejects.toThrow(/^Derived context chain readback unavailable$/);
  });
});
