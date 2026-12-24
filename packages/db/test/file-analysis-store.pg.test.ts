import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { openCommitSnapshotStore } from '../src/commit-snapshot-store.js';
import {
  openFileAnalysisFixtureDatabase,
  openFileAnalysisStore,
} from '../src/file-analysis-store.js';
import { CHANGED_AREAS, scoreDiffRisk, selectReviewFiles } from '@ctr/core';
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

describe.runIf(enabled)('file analysis on PostgreSQL', () => {
  it('replays, rejects tampering and conflicting writes, and preserves isolation and retention', async () => {
    const f = await startSnapshotAdmissionFixture();
    let database: ReturnType<typeof openFileAnalysisFixtureDatabase> | undefined;
    try {
      await f.postgres.admin.query(
        `GRANT SELECT, INSERT ON ${f.table('review_run_file_analysis')} TO snapshot_admission_service`,
      );
      const a = await f.seedBinding();
      const b = await f.seedBinding();
      const run = await admitVerified(f, a, 11, 'package-lock.json');
      const capture = await f.postgres.admin.query(
        `SELECT capture_content_hash FROM ${f.table('commit_snapshots')} WHERE id=$1`,
        [run.snapshotId],
      );
      const key = {
        tenantId: a.tenantId,
        runId: run.runId,
        snapshotId: run.snapshotId,
        headSha: head,
        inputDigest: 'd'.repeat(64),
      };
      const selection = selectReviewFiles({
        baseSha: 'b'.repeat(40),
        headSha: head,
        attributeBaseSha: 'b'.repeat(40),
        files: [{ path: 'package-lock.json' }],
        attributeOutput:
          'package-lock.json\0linguist-generated\0set\0package-lock.json\0linguist-vendored\0unset\0',
        mandatoryAgents: Array.from({ length: 64 }, (_, i) => 'required-' + i),
        floorAgents: Array.from({ length: 64 }, (_, i) => 'floor-' + i),
      });
      expect(selection.requiredAgents).toHaveLength(129);
      const risk = scoreDiffRisk(
        { paths: [...selection.routingPaths], changedLines: 1, sensitivity: 'ordinary' },
        {
          method: 'weighted-sum-v1',
          version: 'v1',
          areaWeights: CHANGED_AREAS.map((area) => ({ area, weight: 1 })),
          perChangedLine: 1,
          sensitivityWeights: [{ key: 'ordinary', weight: 1 }],
        },
      );
      const value = {
        baseSha: 'b'.repeat(40),
        snapshotHash: capture.rows[0].capture_content_hash as string,
        attributesHash: 'e'.repeat(64),
        gitVersion: 'git version 2.45.0',
        policyDigest: 'f'.repeat(64),
        selection,
        risk,
      };
      expect(() => openFileAnalysisStore(f.database)).toThrow('File analysis invalid_input');
      const options = { connectionString: f.serviceConnectionString, schema: f.schema };
      expect(() => openFileAnalysisFixtureDatabase({ ...options, schema: 'public' })).toThrow(
        'File analysis invalid_input',
      );
      expect(() =>
        openFileAnalysisFixtureDatabase({
          ...options,
          connectionString: 'postgresql://localhost/postgres',
        }),
      ).toThrow('File analysis invalid_input');
      database = openFileAnalysisFixtureDatabase(options);
      const store = openFileAnalysisStore(database);
      try {
        vi.stubEnv('NODE_ENV', 'production');
        expect(() => openFileAnalysisFixtureDatabase(options)).toThrow(
          'File analysis invalid_input',
        );
        await expect(store.read(key)).rejects.toMatchObject({ reason: 'invalid_input' });
        vi.stubEnv('NODE_ENV', 'test');
        vi.stubEnv('CTR_FIXTURE_TESTS', undefined);
        vi.stubEnv('DB_TESTS_REQUIRED', undefined);
        await expect(store.record(key, value)).rejects.toMatchObject({ reason: 'invalid_input' });
      } finally {
        vi.unstubAllEnvs();
      }
      const down = await readFile(
        new URL('../migrations/0067_review_run_file_analysis.down.sql', import.meta.url),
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
      await expect(
        store.record(key, {
          ...value,
          selection: {
            ...selection,
            requiredAgents: selection.requiredAgents.filter((agent) => agent !== 'supply-shield'),
          },
        }),
      ).rejects.toMatchObject({ reason: 'invalid_input' });
      await expect(
        store.record(key, { ...value, risk: { ...risk, score: risk.score + 1 } }),
      ).rejects.toMatchObject({ reason: 'invalid_input' });
      await expect(
        store.record(key, { ...value, snapshotHash: '1'.repeat(64) }),
      ).rejects.toMatchObject({ reason: 'conflict' });
      expect(await Promise.all([store.record(key, value), store.record(key, value)])).toEqual([
        value,
        value,
      ]);
      const race = await Promise.allSettled([
        store.record(key, value),
        store.record(key, { ...value, attributesHash: '2'.repeat(64) }),
      ]);
      expect(race.map((result) => result.status)).toEqual(['fulfilled', 'rejected']);
      await expect(store.record({ ...key, tenantId: b.tenantId }, value)).rejects.toMatchObject({
        reason: 'conflict',
      });
      expect(await store.read(key)).toEqual(value);
      await expect(
        store.record(key, { ...value, attributesHash: '1'.repeat(64) }),
      ).rejects.toMatchObject({ reason: 'conflict' });
      expect(await store.read({ ...key, tenantId: b.tenantId })).toBeNull();
      await expect(store.read({ ...key, inputDigest: '1'.repeat(64) })).rejects.toMatchObject({
        reason: 'conflict',
      });
      for (const sql of [
        `UPDATE ${f.table('review_run_file_analysis')} SET analysis=analysis`,
        `DELETE FROM ${f.table('review_run_file_analysis')}`,
        `TRUNCATE ${f.table('review_run_file_analysis')}`,
      ])
        await expect(f.postgres.admin.query(sql)).rejects.toMatchObject({ code: '23514' });
      const retained = await f.postgres.worker.connect();
      try {
        await retained.query('BEGIN');
        await retained.query(`SET LOCAL search_path TO "${f.schema}", pg_catalog`);
        await expect(retained.query(down)).rejects.toMatchObject({ code: '23514' });
        await retained.query('ROLLBACK');
      } finally {
        retained.release();
      }
    } finally {
      try {
        await database?.close();
      } finally {
        await f.close();
      }
    }
  });
});
