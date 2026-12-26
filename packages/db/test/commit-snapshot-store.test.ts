import { createHash, randomUUID } from 'node:crypto';
import type { QueryResultRow } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  openCommitSnapshotStore,
  SnapshotAdmissionError,
  type CapturedPullRequest,
  type SnapshotAdmissionBinding,
  type SnapshotAdmissionRequest,
} from '../src/commit-snapshot-store.js';
import { reviewRunProcessingKey } from '../src/processing-keys.js';
import type { TenantDatabase, TenantQueries } from '../src/tenant-database.js';
import { startSnapshotAdmissionFixture } from './support/snapshot-admission-fixture.js';

const headSha = 'a'.repeat(40);
const binding: SnapshotAdmissionBinding = {
  app: 'review',
  installationId: 11,
  repositoryId: 23,
  githubAppId: 41,
  owner: 'fixture',
  repo: 'repo',
};
const identity = {
  tenantId: randomUUID(),
  repositoryId: randomUUID(),
  app: 'review' as const,
  pullNumber: 7,
  expectedHeadSha: headSha,
};

function capture(reference = binding): CapturedPullRequest {
  const content = 'export const safe = true;\n';
  const bytes = Buffer.from(content);
  const document = {
    schemaVersion: 1,
    app: reference.app,
    installationId: reference.installationId,
    repositoryId: reference.repositoryId,
    owner: reference.owner,
    repo: reference.repo,
    pullNumber: 7,
    headSha,
    baseSha: 'b'.repeat(40),
    mergeBaseSha: 'c'.repeat(40),
    files: [
      {
        filename: 'src/a.ts',
        status: 'added',
        sha: createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'),
        additions: 1,
        deletions: 0,
        changes: 1,
        content,
      },
    ],
    diff: `diff --git a/src/a.ts b/src/a.ts\n--- /dev/null\n+++ b/src/a.ts\n@@ -0,0 +1 @@\n+${content}`,
  };
  return {
    snapshot: {
      ...document,
      contentHash: createHash('sha256').update(JSON.stringify(document)).digest('hex'),
    },
    pullRequest: {
      title: 'Actual acquired title',
      authorLogin: 'actual-author',
      baseRef: 'main',
      headRef: 'topic',
      state: 'open',
    },
  };
}

function mutate(change: (value: Record<string, unknown>) => void): CapturedPullRequest {
  const value = capture();
  change(value.snapshot as Record<string, unknown>);
  return value;
}

/** Protocol-only transaction model; real PostgreSQL cases below prove the SQL boundary. */
function model() {
  const internalInstallationId = randomUUID(),
    pullRequestId = randomUUID(),
    snapshotId = randomUUID(),
    runId = randomUUID();
  let snapshot: Record<string, unknown> | undefined;
  let run = false;
  let failCommit = false;
  const statements: string[] = [];
  const values: unknown[][] = [];
  const transaction = vi.fn(
    async (_tenant: string, operation: (queries: TenantQueries) => Promise<unknown>) => {
      let stagedSnapshot = snapshot,
        stagedRun = run;
      const query = vi.fn(async (sql: string, parameters: unknown[] = []) => {
        statements.push(sql);
        values.push(parameters);
        let rows: unknown[] = [];
        if (sql.includes('FROM repositories r JOIN'))
          rows = [
            {
              installation_id: internalInstallationId,
              github_installation_id: '11',
              github_repo_id: '23',
              github_app_id: '41',
              full_name: 'fixture/repo',
            },
          ];
        else if (
          sql.startsWith('SELECT id FROM installations') ||
          sql.startsWith('SELECT id FROM repositories')
        )
          rows = [{ id: internalInstallationId }];
        else if (sql.startsWith('INSERT INTO pull_requests')) rows = [{ id: pullRequestId }];
        else if (sql.startsWith('INSERT INTO commit_snapshots')) {
          if (!stagedSnapshot) {
            stagedSnapshot = {
              id: snapshotId,
              capture_base_ref: parameters[13],
              capture_document: parameters[7],
              capture_content_hash: parameters[8],
              capture_installation_id: parameters[10],
              capture_github_app_id: String(parameters[11]),
            };
            rows = [{ id: snapshotId }];
          }
        } else if (sql.includes('FROM commit_snapshots WHERE'))
          rows = stagedSnapshot ? [stagedSnapshot] : [];
        else if (sql.startsWith('INSERT INTO review_runs')) {
          if (!stagedRun) rows = [{ id: runId }];
          stagedRun = true;
        } else if (sql.includes('SELECT id FROM review_runs'))
          rows = stagedRun ? [{ id: runId }] : [];
        return { command: 'SELECT', rows, rowCount: rows.length, fields: [], oid: 0 };
      });
      const receipt = await operation({ query } as unknown as TenantQueries);
      if (failCommit)
        throw new Error('postgres://SECRET_CREDENTIALS@private-host uncertain COMMIT');
      snapshot = stagedSnapshot;
      run = stagedRun;
      return receipt;
    },
  );
  const database = { transaction, close: async () => {} } as unknown as TenantDatabase;
  return {
    database,
    statements,
    values,
    setFailCommit: (value: boolean) => {
      failCommit = value;
    },
    committed: () => ({ snapshot, run }),
    internalInstallationId,
    legacy: () => {
      if (snapshot) snapshot.capture_base_ref = null;
    },
    rebind: (installationId: string) => {
      if (snapshot) snapshot.capture_installation_id = installationId;
    },
    pullRequestId,
    snapshotId,
  };
}

afterEach(() => vi.useRealTimers());

describe('snapshot admission source boundary', () => {
  it('uses the locked trusted binding, actual metadata and confirmed committed IDs', async () => {
    const fixture = model();
    const acquire = vi.fn(async (trusted, signal) => {
      expect(trusted).toEqual(binding);
      expect(Object.isFrozen(trusted)).toBe(true);
      expect(signal.aborted).toBe(false);
      return capture(trusted);
    });
    const result = await openCommitSnapshotStore(fixture.database).admit(identity, acquire);
    expect(result).toMatchObject({
      tenantId: identity.tenantId,
      repository: 'fixture/repo',
      pullNumber: 7,
      headSha,
      replayed: false,
    });
    expect(Object.isFrozen(result)).toBe(true);
    expect(acquire).toHaveBeenCalledOnce();
    expect(fixture.statements[0]).toContain('pg_advisory_xact_lock');
    expect(fixture.statements[1]).toContain('FROM repositories r JOIN');
    expect(fixture.statements[2]).toContain('FROM installations');
    expect(fixture.statements[3]).toContain('FROM repositories');
    expect(fixture.statements[4]).toContain('FOR SHARE OF b');
    const pr =
      fixture.values[
        fixture.statements.findIndex((sql) => sql.startsWith('INSERT INTO pull_requests'))
      ];
    expect(pr?.slice(3)).toEqual(['Actual acquired title', 'actual-author', 'main', 'topic']);
    expect(fixture.committed().run).toBe(true);
  });

  it.each([
    '\u00a0',
    '\u0085',
    '\u2028',
    '\u2029',
    'feature/\u00a0name',
    'feature/-component',
    '@',
  ])(
    'preserves valid Git ref bytes without Unicode whitespace normalization (%j)',
    async (reference) => {
      const fixture = model();
      const acquired = capture();
      const result = await openCommitSnapshotStore(fixture.database).admit(identity, async () => ({
        ...acquired,
        pullRequest: { ...acquired.pullRequest, baseRef: reference, headRef: reference },
      }));
      expect(result.headSha).toBe(headSha);
      const parameters =
        fixture.values[
          fixture.statements.findIndex((sql) => sql.startsWith('INSERT INTO pull_requests'))
        ];
      expect(parameters?.slice(5)).toEqual([reference, reference]);
    },
  );

  it.each([
    '',
    'ascii space',
    'a\tb',
    'a\nb',
    'a\x7fb',
    'bad~ref',
    'bad^ref',
    'bad:ref',
    'bad?ref',
    'bad*ref',
    'bad[ref',
    'bad\\ref',
    '-leading',
    'HEAD',
    'bad..ref',
    'bad@{ref',
    'trailing.',
    '/leading',
    'trailing/',
    'double//slash',
    '.hidden/ref',
    'ends.lock/ref',
    '\ud800',
  ])('rejects unsupported Git ref syntax before metadata insertion (%j)', async (reference) => {
    const fixture = model();
    const acquired = capture();
    await expect(
      openCommitSnapshotStore(fixture.database).admit(identity, async () => ({
        ...acquired,
        pullRequest: { ...acquired.pullRequest, headRef: reference },
      })),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    expect(fixture.statements.some((sql) => sql.startsWith('INSERT'))).toBe(false);
  });

  it('returns identical IDs on replay and never resets terminal run state', async () => {
    const fixture = model();
    const store = openCommitSnapshotStore(fixture.database);
    const one = await store.admit(identity, async () => capture());
    const two = await store.admit(identity, async () => capture());
    expect(two).toEqual({ ...one, replayed: true });
    expect(fixture.statements.some((sql) => sql.startsWith('UPDATE review_runs'))).toBe(false);
  });

  it('reads the review run back by the installation-bound processing key', async () => {
    const fixture = model();
    await openCommitSnapshotStore(fixture.database).admit(identity, async () => capture());
    const index = fixture.statements.findIndex((sql) => sql.includes('SELECT id FROM review_runs'));
    expect(fixture.values[index]?.[5]).toBe(
      reviewRunProcessingKey({
        tenantId: identity.tenantId,
        pullRequestId: fixture.pullRequestId,
        commitSnapshotId: fixture.snapshotId,
        headSha,
      }),
    );
    const snapshot = fixture.statements.findIndex((sql) =>
      sql.startsWith('INSERT INTO commit_snapshots'),
    );
    expect(fixture.values[snapshot]?.[10]).toBe(fixture.internalInstallationId);
  });

  it('never reuses a same-head snapshot captured by another installation for a review run', async () => {
    const fixture = model();
    const store = openCommitSnapshotStore(fixture.database);
    await store.admit(identity, async () => capture());
    fixture.rebind(randomUUID());
    const before = fixture.statements.length;
    await expect(store.admit(identity, async () => capture())).rejects.toMatchObject({
      reason: 'conflict',
    });
    expect(
      fixture.statements.slice(before).some((sql) => sql.startsWith('INSERT INTO review_runs')),
    ).toBe(false);
  });

  it('rejects changed and unknown branch provenance while retaining the original capture', async () => {
    const fixture = model();
    const store = openCommitSnapshotStore(fixture.database);
    const first = await store.admit(identity, async () => capture());
    const acquired = capture();
    await expect(
      store.admit(identity, async () => ({
        ...acquired,
        pullRequest: { ...acquired.pullRequest, baseRef: 'release' },
      })),
    ).rejects.toMatchObject({ reason: 'conflict' });
    expect(fixture.committed().snapshot?.capture_base_ref).toBe('main');
    expect((await store.admit(identity, async () => capture())).snapshotId).toBe(first.snapshotId);
    fixture.legacy();
    await expect(store.admit(identity, async () => capture())).rejects.toMatchObject({
      reason: 'conflict',
    });
    expect(fixture.committed().snapshot?.capture_base_ref).toBeNull();
  });

  it('rejects missing or invalid acquired base branch before writes', async () => {
    for (const baseRef of ['', 'bad ref', undefined]) {
      const fixture = model();
      const acquired = capture();
      await expect(
        openCommitSnapshotStore(fixture.database).admit(identity, async () => ({
          ...acquired,
          pullRequest: { ...acquired.pullRequest, baseRef: baseRef as string },
        })),
      ).rejects.toMatchObject({ reason: 'invalid_input' });
      expect(fixture.statements.some((sql) => sql.startsWith('INSERT'))).toBe(false);
    }
  });

  it('does not return or retain admission when COMMIT fails; retry remains possible', async () => {
    const fixture = model();
    const store = openCommitSnapshotStore(fixture.database);
    fixture.setFailCommit(true);
    await expect(store.admit(identity, async () => capture())).rejects.toMatchObject({
      reason: 'unavailable',
      message: 'Snapshot admission unavailable',
    });
    expect(fixture.committed()).toEqual({ snapshot: undefined, run: false });
    fixture.setFailCommit(false);
    expect((await store.admit(identity, async () => capture())).replayed).toBe(false);
  });

  it.each([
    { tenantId: 'claimed-tenant' },
    { repositoryId: 'claimed-repo' },
    { app: 'other' },
    { pullNumber: 0 },
    { pullNumber: 2147483648 },
    { expectedHeadSha: 'branch' },
  ])('rejects invalid admission input before opening the database (%j)', async (change) => {
    const fixture = model();
    await expect(
      openCommitSnapshotStore(fixture.database).admit(
        { ...identity, ...change } as SnapshotAdmissionRequest,
        async () => capture(),
      ),
    ).rejects.toBeInstanceOf(SnapshotAdmissionError);
    expect(fixture.database.transaction).not.toHaveBeenCalled();
  });

  it.each([
    (value: Record<string, unknown>) => {
      value.app = 'planner';
    },
    (value: Record<string, unknown>) => {
      value.installationId = 12;
    },
    (value: Record<string, unknown>) => {
      value.repositoryId = 24;
    },
    (value: Record<string, unknown>) => {
      value.owner = 'untrusted';
    },
    (value: Record<string, unknown>) => {
      value.repo = 'untrusted';
    },
    (value: Record<string, unknown>) => {
      value.pullNumber = 8;
    },
    (value: Record<string, unknown>) => {
      value.headSha = 'd'.repeat(40);
    },
    (value: Record<string, unknown>) => {
      value.contentHash = '0'.repeat(64);
    },
    (value: Record<string, unknown>) => {
      value.diff = 'different bytes';
    },
    (value: Record<string, unknown>) => {
      value.captureTime = 'volatile';
    },
    (value: Record<string, unknown>) => {
      value.files = new Array(101).fill((value.files as unknown[])[0]);
    },
    (value: Record<string, unknown>) => {
      (value.files as Record<string, unknown>[])[0]!.content = 'forged';
    },
    (value: Record<string, unknown>) => {
      (value.files as Record<string, unknown>[])[0]!.filename = '../escape';
    },
  ])(
    'rejects mismatched identity, provenance, hash or unsupported full text (%#)',
    async (change) => {
      const fixture = model();
      await expect(
        openCommitSnapshotStore(fixture.database).admit(identity, async () => mutate(change)),
      ).rejects.toMatchObject({ reason: 'invalid_input' });
      expect(fixture.committed().run).toBe(false);
      expect(fixture.statements.some((sql) => sql.startsWith('INSERT'))).toBe(false);
    },
  );

  it('does not invoke getters or toJSON on acquired data', async () => {
    const fixture = model();
    const getter = vi.fn(() => 'SECRET');
    const acquired = capture();
    Object.defineProperty(acquired.snapshot, 'headSha', { enumerable: true, get: getter });
    await expect(
      openCommitSnapshotStore(fixture.database).admit(identity, async () => acquired),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    expect(getter).not.toHaveBeenCalled();
    const hook = vi.fn(() => capture().snapshot);
    await expect(
      openCommitSnapshotStore(fixture.database).admit(identity, async () => ({
        ...capture(),
        snapshot: { toJSON: hook },
      })),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    expect(hook).not.toHaveBeenCalled();
  });

  it('snapshots request identity before awaiting and sanitizes acquisition failures', async () => {
    const fixture = model();
    const provided = { ...identity };
    const result = await openCommitSnapshotStore(fixture.database).admit(provided, async () => {
      provided.expectedHeadSha = 'd'.repeat(40);
      return capture();
    });
    expect(result.headSha).toBe(headSha);
    await expect(
      openCommitSnapshotStore(fixture.database).admit(identity, async () => {
        throw new Error('PRIVATE_API_RESPONSE');
      }),
    ).rejects.toMatchObject({ reason: 'unavailable', message: 'Snapshot admission unavailable' });
  });

  it('cancels during acquisition without writing any admission', async () => {
    const fixture = model();
    const controller = new AbortController();
    await expect(
      openCommitSnapshotStore(fixture.database).admit(
        { ...identity, signal: controller.signal },
        async (_binding, signal) => {
          controller.abort();
          expect(signal.aborted).toBe(true);
          return capture();
        },
      ),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    expect(fixture.committed().run).toBe(false);
  });

  it('bounds a hung acquisition and aborts its owned signal', async () => {
    vi.useFakeTimers();
    const fixture = model();
    let signal: AbortSignal | undefined;
    const running = openCommitSnapshotStore(fixture.database).admit(
      identity,
      async (_binding, received) => {
        signal = received;
        return new Promise<CapturedPullRequest>(() => {});
      },
    );
    const rejected = expect(running).rejects.toMatchObject({ reason: 'unavailable' });
    await vi.advanceTimersByTimeAsync(30_000);
    await rejected;
    expect(signal?.aborted).toBe(true);
    expect(fixture.committed().run).toBe(false);
  });
});

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
describe.runIf(enabled)('real checked-role snapshot admission', () => {
  let fixture: Awaited<ReturnType<typeof startSnapshotAdmissionFixture>>;
  beforeAll(async () => {
    fixture = await startSnapshotAdmissionFixture();
  }, 30_000);
  afterAll(async () => {
    await fixture?.close();
  }, 30_000);

  async function seeded() {
    const row = await fixture.seedBinding();
    const request = {
      tenantId: row.tenantId,
      repositoryId: row.repositoryId,
      app: row.app,
      pullNumber: 7,
      expectedHeadSha: headSha,
    };
    const trusted = {
      app: row.app,
      installationId: row.githubInstallationId,
      repositoryId: row.githubRepositoryId,
      githubAppId: row.githubAppId,
      owner: row.owner,
      repo: row.repo,
    };
    return { row, request, trusted, store: openCommitSnapshotStore(fixture.database) };
  }

  it('creates the real PR, immutable snapshot and run, then converges identical concurrent replay', async () => {
    const { row, request, trusted, store } = await seeded();
    const acquire = vi.fn(async (received) => {
      expect(received).toEqual(trusted);
      return capture(trusted);
    });
    const results = await Promise.all([
      store.admit(request, acquire),
      store.admit(request, acquire),
    ]);
    expect(results[0]?.runId).toBe(results[1]?.runId);
    expect(results.map((result) => result.replayed).sort()).toEqual([false, true]);
    const counts = await fixture.postgres.admin.query(
      `SELECT
      (SELECT count(*) FROM ${fixture.table('pull_requests')} WHERE tenant_id=$1)::int AS prs,
      (SELECT count(*) FROM ${fixture.table('commit_snapshots')} WHERE tenant_id=$1)::int AS snapshots,
      (SELECT count(*) FROM ${fixture.table('review_runs')} WHERE tenant_id=$1)::int AS runs`,
      [row.tenantId],
    );
    expect(counts.rows).toEqual([{ prs: 1, snapshots: 1, runs: 1 }]);
    const stored = await fixture.postgres.admin.query(
      `SELECT title,author_login,base_ref,head_ref FROM ${fixture.table('pull_requests')} WHERE tenant_id=$1`,
      [row.tenantId],
    );
    expect(stored.rows).toEqual([
      {
        title: 'Actual acquired title',
        author_login: 'actual-author',
        base_ref: 'main',
        head_ref: 'topic',
      },
    ]);
  });

  it('persists the processing key and binds it to the admitting installation and head SHA', async () => {
    const { row, request, trusted, store } = await seeded();
    const first = await store.admit(request, async () => capture(trusted));
    const redelivered = await store.admit(request, async () => capture(trusted));
    expect(redelivered).toEqual({ ...first, replayed: true });
    const stored = await fixture.postgres.admin.query(
      `SELECT r.idempotency_key,r.pull_request_id,r.head_sha,s.capture_installation_id
       FROM ${fixture.table('review_runs')} r
       JOIN ${fixture.table('commit_snapshots')} s ON s.id=r.commit_snapshot_id AND s.tenant_id=r.tenant_id
       WHERE r.tenant_id=$1`,
      [row.tenantId],
    );
    expect(stored.rows).toHaveLength(1);
    const run = stored.rows[0]!;
    expect(run).toMatchObject({ head_sha: headSha, capture_installation_id: row.installationId });
    expect(run.idempotency_key).toBe(
      reviewRunProcessingKey({
        tenantId: row.tenantId,
        pullRequestId: run.pull_request_id,
        commitSnapshotId: first.snapshotId,
        headSha,
      }),
    );
  });

  it('persists branch independently, rejects changed replay, and rolls back PR updates', async () => {
    const { row, request, trusted, store } = await seeded();
    const first = await store.admit(request, async () => capture(trusted));
    const acquired = capture(trusted);
    await expect(
      store.admit(request, async () => ({
        ...acquired,
        pullRequest: { ...acquired.pullRequest, baseRef: 'release' },
      })),
    ).rejects.toMatchObject({ reason: 'conflict' });
    const saved = await fixture.postgres.admin.query(
      `SELECT s.capture_base_ref,p.base_ref FROM ${fixture.table('commit_snapshots')} s
       JOIN ${fixture.table('pull_requests')} p ON p.id=s.pull_request_id WHERE s.id=$1`,
      [first.snapshotId],
    );
    expect(saved.rows).toEqual([{ capture_base_ref: 'main', base_ref: 'main' }]);
    await fixture.postgres.admin.query(
      `UPDATE ${fixture.table('pull_requests')} SET base_ref='later' WHERE tenant_id=$1`,
      [row.tenantId],
    );
    expect(
      (
        await fixture.postgres.admin.query(
          `SELECT capture_base_ref FROM ${fixture.table('commit_snapshots')} WHERE id=$1`,
          [first.snapshotId],
        )
      ).rows,
    ).toEqual([{ capture_base_ref: 'main' }]);
    await expect(
      fixture.database.transaction(row.tenantId, (q) =>
        q.query('UPDATE commit_snapshots SET capture_base_ref=$1 WHERE id=$2', [
          'release',
          first.snapshotId,
        ]),
      ),
    ).rejects.toMatchObject({ reason: 'unavailable', message: 'Tenant database unavailable' });
    // The checked application boundary sanitizes SQLSTATE. Verify the underlying
    // trigger through the same restricted service role, without weakening that boundary.
    const { Pool } = await import('pg');
    const direct = new Pool({ connectionString: fixture.serviceConnectionString, max: 1 });
    const client = await direct.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL search_path TO "${fixture.schema}",pg_catalog`);
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [row.tenantId]);
      await expect(
        client.query('UPDATE commit_snapshots SET capture_base_ref=$1 WHERE id=$2', [
          'release',
          first.snapshotId,
        ]),
      ).rejects.toMatchObject({ code: '23514' });
    } finally {
      await client.query('ROLLBACK');
      client.release();
      await direct.end();
    }

    expect((await store.admit(request, async () => capture(trusted))).replayed).toBe(true);
    const other = await seeded();
    const invisible = await fixture.database.transaction(other.row.tenantId, (q) =>
      q.query('SELECT capture_base_ref FROM commit_snapshots WHERE id=$1', [first.snapshotId]),
    );
    expect(invisible.rows).toEqual([]);
  });

  it('preserves a genuine pre-0044 verified capture with unknown branch provenance', async () => {
    const fixture = await startSnapshotAdmissionFixture();
    const row = await fixture.seedBinding();
    const request = {
      tenantId: row.tenantId,
      repositoryId: row.repositoryId,
      app: row.app,
      pullNumber: 7,
      expectedHeadSha: headSha,
    };
    const trusted = {
      app: row.app,
      installationId: row.githubInstallationId,
      repositoryId: row.githubRepositoryId,
      githubAppId: row.githubAppId,
      owner: row.owner,
      repo: row.repo,
    };
    const store = openCommitSnapshotStore(fixture.database);
    const directory = new URL('../migrations/', import.meta.url);
    const { readFile } = await import('node:fs/promises');
    const client = await fixture.postgres.worker.connect();
    const apply = async (name: string) => {
      await client.query('BEGIN');
      try {
        await client.query(`SET LOCAL search_path TO "${fixture.schema}",pg_catalog`);
        await client.query(await readFile(new URL(name, directory), 'utf8'));
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    };
    try {
      await apply('0044_snapshot_base_ref.down.sql');
      const acquired = capture(trusted);
      const { contentHash, ...document } = acquired.snapshot as Record<string, unknown>;
      const pr = await fixture.postgres.admin.query(
        `INSERT INTO ${fixture.table('pull_requests')}
         (tenant_id,repository_id,github_pr_number,title,author_login,base_ref,head_ref,state)
         VALUES($1,$2,7,'Before migration','author','historic','topic','open') RETURNING id`,
        [row.tenantId, row.repositoryId],
      );
      const saved = await fixture.postgres.admin.query(
        `INSERT INTO ${fixture.table('commit_snapshots')}
         (tenant_id,repository_id,pull_request_id,head_sha,base_sha,diff,files,
          capture_document,capture_content_hash,capture_app_namespace,capture_installation_id,
          capture_github_app_id,merge_base_sha)
         VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13) RETURNING id`,
        [
          row.tenantId,
          row.repositoryId,
          pr.rows[0]!.id,
          headSha,
          document.baseSha,
          document.diff,
          JSON.stringify(document.files),
          JSON.stringify(document),
          contentHash,
          row.app,
          row.installationId,
          row.githubAppId,
          document.mergeBaseSha,
        ],
      );
      await apply('0044_snapshot_base_ref.sql');
      await expect(store.admit(request, async () => acquired)).rejects.toMatchObject({
        reason: 'conflict',
      });
      const after = await fixture.postgres.admin.query(
        `SELECT capture_base_ref,capture_document,capture_content_hash
         FROM ${fixture.table('commit_snapshots')} WHERE id=$1`,
        [saved.rows[0]!.id],
      );
      expect(after.rows).toEqual([
        {
          capture_base_ref: null,
          capture_document: JSON.stringify(document),
          capture_content_hash: contentHash,
        },
      ]);
    } finally {
      client.release();
      await fixture.close();
    }
  });

  it('persists genuine non-ASCII whitespace Git refs exactly in the real PR metadata', async () => {
    const { row, request, trusted, store } = await seeded();
    const acquired = capture(trusted);
    await store.admit(request, async () => ({
      ...acquired,
      pullRequest: { ...acquired.pullRequest, baseRef: '\u0085', headRef: '\u00a0\u2028\u2029' },
    }));
    const result = await fixture.postgres.admin.query(
      `SELECT base_ref,head_ref FROM ${fixture.table('pull_requests')} WHERE tenant_id=$1`,
      [row.tenantId],
    );
    expect(result.rows).toEqual([{ base_ref: '\u0085', head_ref: '\u00a0\u2028\u2029' }]);
  });

  it.each(['tenant', 'app', 'suspended', 'archived'] as const)(
    'denies unavailable trusted authority (%s)',
    async (kind) => {
      const { row, request, trusted, store } = await seeded();
      const acquire = vi.fn(async () => capture(trusted));
      if (kind === 'tenant') request.tenantId = randomUUID();
      if (kind === 'app') request.app = 'planner';
      if (kind === 'suspended')
        await fixture.postgres.admin.query(
          `UPDATE ${fixture.table('installations')} SET suspended_at=now() WHERE id=$1`,
          [row.installationId],
        );
      if (kind === 'archived')
        await fixture.postgres.admin.query(
          `UPDATE ${fixture.table('repositories')} SET archived=true WHERE id=$1`,
          [row.repositoryId],
        );
      await expect(store.admit(request, acquire)).rejects.toMatchObject({
        reason: 'missing_binding',
      });
      expect(acquire).not.toHaveBeenCalled();
    },
  );

  it('rejects suspension after reading the snapshot binding hint and before locking the installation', async () => {
    const { row, request, trusted } = await seeded();
    const acquire = vi.fn(async () => capture(trusted));
    let hintRead = false;
    let suspensionCommitted = false;
    const database: TenantDatabase = {
      transaction: (tenant, operation, signal) =>
        fixture.database.transaction(
          tenant,
          (queries) =>
            operation({
              async query<R extends QueryResultRow>(sql: string, values?: unknown[]) {
                if (
                  hintRead &&
                  !suspensionCommitted &&
                  values?.[1] === row.installationId &&
                  /\bFOR SHARE\b/i.test(sql)
                ) {
                  // The admin statement commits on its own connection before the tenant locks.
                  const updated = await fixture.postgres.admin.query(
                    `UPDATE ${fixture.table('installations')} SET suspended_at=now() WHERE id=$1`,
                    [row.installationId],
                  );
                  suspensionCommitted = updated.rowCount === 1;
                }
                const result = await queries.query<R>(sql, values);
                if (result.rows[0]?.['installation_id'] === row.installationId) hintRead = true;
                return result;
              },
            }),
          signal,
        ),
      close: async () => {},
    };
    await expect(openCommitSnapshotStore(database).admit(request, acquire)).rejects.toMatchObject({
      reason: 'missing_binding',
    });
    expect(suspensionCommitted).toBe(true);
    expect(acquire).not.toHaveBeenCalled();
    const retained = await fixture.postgres.admin.query(
      `SELECT installation_id FROM ${fixture.table('repository_installation_bindings')}
       WHERE tenant_id=$1 AND repository_id=$2`,
      [row.tenantId, row.repositoryId],
    );
    expect(retained.rows).toEqual([{ installation_id: row.installationId }]);
  });

  it('keeps first capture immutable and rejects same-head different-base provenance', async () => {
    const { request, trusted, store } = await seeded();
    const first = await store.admit(request, async () => capture(trusted));
    const acquired = capture(trusted);
    const { contentHash: _ignored, ...content } = acquired.snapshot as Record<string, unknown>;
    content.baseSha = 'd'.repeat(40);
    const changed = {
      ...acquired,
      snapshot: {
        ...content,
        contentHash: createHash('sha256').update(JSON.stringify(content)).digest('hex'),
      },
    };
    await expect(store.admit(request, async () => changed)).rejects.toMatchObject({
      reason: 'conflict',
    });
    expect((await store.admit(request, async () => capture(trusted))).snapshotId).toBe(
      first.snapshotId,
    );
  });

  it('rolls back cancelled captures and permits a clean retry', async () => {
    const { request, trusted, store } = await seeded();
    const controller = new AbortController();
    await expect(
      store.admit({ ...request, signal: controller.signal }, async () => {
        controller.abort();
        return capture(trusted);
      }),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    expect((await store.admit(request, async () => capture(trusted))).replayed).toBe(false);
  });

  it('does not overwrite first capture with another valid App binding on the same repository', async () => {
    const { row, request, trusted, store } = await seeded();
    const first = await store.admit(request, async () => capture(trusted));
    const plannerId = randomUUID();
    await fixture.postgres.admin.query(
      `INSERT INTO ${fixture.table('installations')}
      (id,tenant_id,organization_id,github_installation_id,app_slug,app_namespace,github_app_id)
      SELECT $1,tenant_id,organization_id,$2,'fixture-planner','planner',42
      FROM ${fixture.table('installations')} WHERE id=$3`,
      [plannerId, row.githubInstallationId + 10_000, row.installationId],
    );
    await fixture.postgres.admin.query(
      `INSERT INTO ${fixture.table('repository_installation_bindings')}
      (tenant_id,repository_id,installation_id,organization_id,app_namespace,github_app_id)
      SELECT tenant_id,id,$1,organization_id,'planner',42 FROM ${fixture.table('repositories')} WHERE id=$2`,
      [plannerId, row.repositoryId],
    );
    const plannerBinding: SnapshotAdmissionBinding = {
      ...trusted,
      app: 'planner',
      installationId: row.githubInstallationId + 10_000,
      githubAppId: 42,
    };
    await expect(
      store.admit({ ...request, app: 'planner' }, async (resolved) => {
        expect(resolved).toEqual(plannerBinding);
        return capture(plannerBinding);
      }),
    ).rejects.toMatchObject({ reason: 'conflict' });
    expect((await store.admit(request, async () => capture(trusted))).snapshotId).toBe(
      first.snapshotId,
    );
  });

  it('does not upgrade an unverified legacy snapshot into trusted replay', async () => {
    const { row, request, trusted, store } = await seeded();
    const pr = await fixture.postgres.admin.query(
      `INSERT INTO ${fixture.table('pull_requests')}
      (tenant_id,repository_id,github_pr_number,title,author_login,base_ref,head_ref,state)
      VALUES($1,$2,7,'Legacy title','legacy-author','main','branch','open') RETURNING id`,
      [row.tenantId, row.repositoryId],
    );
    await fixture.postgres.admin.query(
      `INSERT INTO ${fixture.table('commit_snapshots')}
      (tenant_id,repository_id,pull_request_id,head_sha,files) VALUES($1,$2,$3,$4,'[]'::jsonb)`,
      [row.tenantId, row.repositoryId, pr.rows[0]!.id, headSha],
    );
    await expect(store.admit(request, async () => capture(trusted))).rejects.toMatchObject({
      reason: 'conflict',
    });
    const after = await fixture.postgres.admin.query(
      `SELECT title FROM ${fixture.table('pull_requests')}
      WHERE id=$1`,
      [pr.rows[0]!.id],
    );
    expect(after.rows).toEqual([{ title: 'Legacy title' }]);
  });

  it('cannot read another tenant capture through the checked role', async () => {
    const one = await seeded(),
      two = await seeded();
    const receipt = await one.store.admit(one.request, async () => capture(one.trusted));
    const result = await fixture.database.transaction(two.request.tenantId, (queries) =>
      queries.query('SELECT id FROM commit_snapshots WHERE id=$1', [receipt.snapshotId]),
    );
    expect(result.rows).toEqual([]);
  });

  it('refuses a real COMMIT that PostgreSQL converted to ROLLBACK after all inserts', async () => {
    const { row, request, trusted } = await seeded();
    const uncommittable: TenantDatabase = {
      transaction: (tenant, operation, signal) =>
        fixture.database.transaction(
          tenant,
          async (queries) => {
            const receipt = await operation(queries);
            // All adapter writes completed. Abort the actual transaction immediately
            // before the checked factory attempts COMMIT, then swallow that SQL error.
            await queries.query('SELECT 1 / 0').catch(() => {});
            return receipt;
          },
          signal,
        ),
      close: async () => {},
    };
    await expect(
      openCommitSnapshotStore(uncommittable).admit(request, async () => capture(trusted)),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    const result = await fixture.postgres.admin.query(
      `SELECT count(*)::int AS count
      FROM ${fixture.table('commit_snapshots')} WHERE tenant_id=$1`,
      [row.tenantId],
    );
    expect(result.rows).toEqual([{ count: 0 }]);
    expect(
      (await openCommitSnapshotStore(fixture.database).admit(request, async () => capture(trusted)))
        .replayed,
    ).toBe(false);
  });

  it('converges after committed persistence whose caller lost the confirmation', async () => {
    const { row, request, trusted, store } = await seeded();
    const lostConfirmation: TenantDatabase = {
      transaction: async (tenant, operation, signal) => {
        await fixture.database.transaction(tenant, operation, signal);
        // Model loss between a genuinely confirmed database COMMIT and this
        // service caller receiving its result, not a simulated network outage.
        throw new Error('lost caller confirmation after committed transaction');
      },
      close: async () => {},
    };
    await expect(
      openCommitSnapshotStore(lostConfirmation).admit(request, async () => capture(trusted)),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    const stored = await fixture.postgres.admin.query(
      `SELECT id FROM ${fixture.table('review_runs')} WHERE tenant_id=$1`,
      [row.tenantId],
    );
    expect(stored.rows).toHaveLength(1);
    const retried = await store.admit(request, async () => capture(trusted));
    expect(retried.replayed).toBe(true);
    expect(retried.runId).toBe(stored.rows[0]?.id);
  });
});
