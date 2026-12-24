import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { openCommitSnapshotStore } from '../src/commit-snapshot-store.js';
import { openRoutingDecisionStore } from '../src/routing-decision-store.js';
import { startSnapshotAdmissionFixture } from './support/snapshot-admission-fixture.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const blob = (content: string) => {
  const bytes = Buffer.from(content, 'utf8');
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
};
const head = 'a'.repeat(40);
function file(filename: string, content: string, previousFilename?: string) {
  const lines = content.split('\n').length;
  return {
    filename,
    status: previousFilename === undefined ? 'modified' : 'renamed',
    sha: blob(content),
    ...(previousFilename === undefined ? {} : { previousFilename }),
    additions: lines,
    deletions: 0,
    changes: lines,
    content,
  };
}

type Fixture = Awaited<ReturnType<typeof startSnapshotAdmissionFixture>>;
type Binding = Awaited<ReturnType<Fixture['seedBinding']>>;

async function admitVerified(f: Fixture, binding: Binding, pullNumber: number, filename: string) {
  const capture = {
    schemaVersion: 1,
    app: binding.app,
    installationId: binding.githubInstallationId,
    repositoryId: binding.githubRepositoryId,
    owner: binding.owner,
    repo: binding.repo,
    pullNumber,
    headSha: head,
    baseSha: 'b'.repeat(40),
    mergeBaseSha: 'c'.repeat(40),
    files: [file(filename, 'export {};')],
    diff: 'diff\n',
  };
  return openCommitSnapshotStore(f.database).admit(
    {
      tenantId: binding.tenantId,
      repositoryId: binding.repositoryId,
      app: binding.app,
      pullNumber,
      expectedHeadSha: head,
    },
    async () => ({
      snapshot: { ...capture, contentHash: hash(JSON.stringify(capture)) },
      pullRequest: {
        title: 'Fixture',
        authorLogin: 'author',
        baseRef: 'main',
        headRef: 'topic',
        state: 'open',
      },
    }),
  );
}

describe.runIf(enabled)('approved routing decision on PostgreSQL', () => {
  it('isolates tenants, checks bindings, replays exactly, and retains immutable decisions', async () => {
    const f = await startSnapshotAdmissionFixture();
    try {
      await f.postgres.admin.query(
        `GRANT SELECT, INSERT ON ${f.table('review_run_routing')} TO snapshot_admission_service`,
      );
      const a = await f.seedBinding();
      const b = await f.seedBinding();
      const model = randomUUID();
      const connection = randomUUID();
      await f.postgres.admin.query(
        `INSERT INTO ${f.table('provider_connection_versions')} (tenant_id,id,version,provider_id,endpoint_origin,vault_reference) VALUES ($1,$2,1,'mock','mock://local','vault://test/mock')`,
        [a.tenantId, connection],
      );
      await f.postgres.admin.query(
        `INSERT INTO ${f.table('model_registry_versions')} (tenant_id,id,version,connection_id,connection_version,model_alias,streaming,structured_output,context_window,max_output_tokens,prompt_compatibility) VALUES ($1,$2,1,$3,1,'test',true,false,100,10,'plain-text/v1')`,
        [a.tenantId, model, connection],
      );
      const run = await admitVerified(f, a, 11, 'src/a.ts');
      const key = {
        tenantId: a.tenantId,
        runId: run.runId,
        snapshotId: run.snapshotId,
        headSha: head,
        inputDigest: 'd'.repeat(64),
      };
      const value = {
        floorDepth: 1,
        modelId: model,
        modelVersion: 1,
        decision: {
          tableVersion: 'v1',
          mandatoryAgents: ['a'],
          selectedAgents: ['a'],
          depth: 1,
          justification: 'approved',
        },
      };
      const store = openRoutingDecisionStore(f.database);
      const down = await readFile(
        new URL('../migrations/0066_review_run_routing.down.sql', import.meta.url),
        'utf8',
      );
      const owner = await f.postgres.worker.connect();
      try {
        await owner.query('BEGIN');
        await owner.query(`SET LOCAL search_path TO "${f.schema}", pg_catalog`);
        await owner.query(down);
        await owner.query('ROLLBACK');
      } finally {
        owner.release();
      }
      expect(await store.read(key)).toBeNull();
      for (const decision of [
        { ...value.decision, selectedAgents: [] },
        { ...value.decision, depth: 1.5 },
        { ...value.decision, justification: '  ' },
        { ...value.decision, justification: undefined },
      ]) {
        await expect(
          f.postgres.admin.query(
            `INSERT INTO ${f.table('review_run_routing')}
            (tenant_id, review_run_id, snapshot_id, head_sha, input_digest, floor_depth, model_id, model_version, decision)
            VALUES ($1,$2,$3,$4,$5,1,$6,1,$7::jsonb)`,
            [
              a.tenantId,
              run.runId,
              run.snapshotId,
              head,
              key.inputDigest,
              model,
              JSON.stringify(decision),
            ],
          ),
        ).rejects.toMatchObject({ code: '23514' });
      }
      expect(await Promise.all([store.record(key, value), store.record(key, value)])).toEqual([
        value,
        value,
      ]);
      expect(await store.record(key, value)).toEqual(value);
      await expect(
        store.record(key, { ...value, decision: { ...value.decision, justification: 'changed' } }),
      ).rejects.toMatchObject({ reason: 'conflict' });
      expect(await store.read(key)).toEqual(value);
      const retainedOwner = await f.postgres.worker.connect();
      try {
        await retainedOwner.query('BEGIN');
        await retainedOwner.query(`SET LOCAL search_path TO "${f.schema}", pg_catalog`);
        await expect(retainedOwner.query(down)).rejects.toMatchObject({ code: '23514' });
        await retainedOwner.query('ROLLBACK');
      } finally {
        retainedOwner.release();
      }
      expect(await store.read({ ...key, tenantId: b.tenantId })).toBeNull();
      for (const wrong of [
        { inputDigest: 'e'.repeat(64) },
        { headSha: 'f'.repeat(40) },
        { snapshotId: '00000000-0000-0000-0000-000000000000' },
      ]) {
        await expect(store.read({ ...key, ...wrong })).rejects.toMatchObject({
          reason: 'conflict',
        });
        await expect(store.record({ ...key, ...wrong }, value)).rejects.toMatchObject({
          reason: 'conflict',
        });
      }
      await expect(store.record(key, { ...value, modelVersion: 2 })).rejects.toMatchObject({
        reason: 'conflict',
      });
      await expect(
        store.record(key, { ...value, decision: { ...value.decision, justification: null } }),
      ).rejects.toMatchObject({ reason: 'invalid_input' });
      await expect(store.record(key, { ...value, floorDepth: 2 })).rejects.toMatchObject({
        reason: 'invalid_input',
      });
      await expect(
        f.postgres.admin.query(
          `UPDATE ${f.table('review_run_routing')} SET model_version=1 WHERE review_run_id=$1`,
          [run.runId],
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        f.postgres.admin.query(
          `DELETE FROM ${f.table('review_run_routing')} WHERE review_run_id=$1`,
          [run.runId],
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        f.postgres.admin.query(`TRUNCATE ${f.table('review_run_routing')}`),
      ).rejects.toMatchObject({ code: '23514' });
      expect(await store.read(key)).toEqual(value);
    } finally {
      await f.close();
    }
  });
});
