import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { openCommitSnapshotStore, type CapturedPullRequest } from '../src/commit-snapshot-store.js';
import { recoverOpenPullRequestHead } from '../src/open-pr-head-recovery.js';
import { reviewRunProcessingKey } from '../src/processing-keys.js';
import { openTenantDatabase } from '../src/tenant-database.js';
import { startSnapshotAdmissionFixture } from './support/snapshot-admission-fixture.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);

const firstHeadSha = 'a'.repeat(40);
const secondHeadSha = 'b'.repeat(40);
const baseSha = 'c'.repeat(40);
const mergeBaseSha = 'd'.repeat(40);

type SeededBinding = Awaited<
  ReturnType<Awaited<ReturnType<typeof startSnapshotAdmissionFixture>>['seedBinding']>
>;

interface SnapshotRow {
  pull_request_id: string;
  capture_installation_id: string;
  head_sha: string;
}

interface ReviewRunRow {
  id: string;
  pull_request_id: string;
  commit_snapshot_id: string;
  head_sha: string;
  idempotency_key: string;
}

function buildCapture(
  binding: SeededBinding,
  pullNumber: number,
  headSha: string,
): CapturedPullRequest {
  const content = `export const head = '${headSha.slice(0, 8)}';\n`;
  const bytes = Buffer.from(content);
  const document = {
    schemaVersion: 1,
    app: binding.app,
    installationId: binding.githubInstallationId,
    repositoryId: binding.githubRepositoryId,
    owner: binding.owner,
    repo: binding.repo,
    pullNumber,
    headSha,
    baseSha,
    mergeBaseSha,
    files: [
      {
        filename: 'src/parity.ts',
        status: 'added',
        sha: createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'),
        additions: 1,
        deletions: 0,
        changes: 1,
        content,
      },
    ],
    diff: `diff --git a/src/parity.ts b/src/parity.ts\n--- /dev/null\n+++ b/src/parity.ts\n@@ -0,0 +1 @@\n+${content}`,
  };
  return {
    snapshot: {
      ...document,
      contentHash: createHash('sha256').update(JSON.stringify(document)).digest('hex'),
    },
    pullRequest: {
      title: `Fixture PR ${pullNumber}`,
      authorLogin: 'fixture-author',
      baseRef: 'main',
      headRef: 'topic',
      state: 'open',
    },
  };
}

describe.skipIf(!enabled)(
  'open pull request sweep recovery and commit snapshot key parity on PostgreSQL',
  () => {
    let fixture: Awaited<ReturnType<typeof startSnapshotAdmissionFixture>>;
    let seeded: SeededBinding;
    let otherBinding: SeededBinding;

    beforeAll(async () => {
      fixture = await startSnapshotAdmissionFixture();
      seeded = await fixture.seedBinding();
      otherBinding = await fixture.seedBinding();
    }, 60_000);

    afterAll(async () => {
      await fixture?.close();
    });

    async function readSnapshotRow(tenantId: string, snapshotId: string): Promise<SnapshotRow> {
      const result = await fixture.postgres.admin.query<SnapshotRow>(
        `SELECT pull_request_id, capture_installation_id, head_sha
         FROM ${fixture.table('commit_snapshots')}
         WHERE tenant_id = $1 AND id = $2`,
        [tenantId, snapshotId],
      );
      expect(result.rows).toHaveLength(1);
      return result.rows[0]!;
    }

    async function readReviewRunRow(tenantId: string, runId: string): Promise<ReviewRunRow> {
      const result = await fixture.postgres.admin.query<ReviewRunRow>(
        `SELECT id, pull_request_id, commit_snapshot_id, head_sha, idempotency_key
         FROM ${fixture.table('review_runs')}
         WHERE tenant_id = $1 AND id = $2`,
        [tenantId, runId],
      );
      expect(result.rows).toHaveLength(1);
      return result.rows[0]!;
    }

    it('matches the persisted review_runs idempotency key, reuses on reopen/retry, and distinguishes a second head', async () => {
      const pullNumber = 7;
      const store = openCommitSnapshotStore(fixture.database);
      const firstCapture = buildCapture(seeded, pullNumber, firstHeadSha);

      const firstReceipt = await store.admit(
        {
          tenantId: seeded.tenantId,
          repositoryId: seeded.repositoryId,
          app: 'review',
          pullNumber,
          expectedHeadSha: firstHeadSha,
        },
        async () => firstCapture,
      );
      expect(firstReceipt.replayed).toBe(false);

      const firstSnapshotRow = await readSnapshotRow(seeded.tenantId, firstReceipt.snapshotId);
      const firstRunRow = await readReviewRunRow(seeded.tenantId, firstReceipt.runId);
      expect(firstSnapshotRow.capture_installation_id).toBe(seeded.installationId);
      expect(firstSnapshotRow.head_sha).toBe(firstHeadSha);
      expect(firstRunRow.pull_request_id).toBe(firstSnapshotRow.pull_request_id);
      expect(firstRunRow.commit_snapshot_id).toBe(firstReceipt.snapshotId);
      expect(firstRunRow.head_sha).toBe(firstHeadSha);

      const firstCandidate = {
        tenantId: seeded.tenantId,
        installationId: firstSnapshotRow.capture_installation_id,
        pullRequestId: firstSnapshotRow.pull_request_id,
        headSha: firstSnapshotRow.head_sha,
      };
      const firstExpectedResolved = {
        ...firstCandidate,
        commitSnapshotId: firstReceipt.snapshotId,
      };
      const firstAdmitOnce = vi.fn(async () => ({
        status: 'reused' as const,
        runId: firstRunRow.id,
      }));

      await expect(
        recoverOpenPullRequestHead(firstCandidate, {
          resolveSnapshot: async () => firstExpectedResolved,
          admitOnce: firstAdmitOnce,
        }),
      ).resolves.toEqual({ status: 'reused', runId: firstRunRow.id });

      expect(firstAdmitOnce).toHaveBeenCalledExactlyOnceWith(
        firstRunRow.idempotency_key,
        firstExpectedResolved,
      );
      expect(reviewRunProcessingKey(firstExpectedResolved)).toBe(firstRunRow.idempotency_key);

      // Reopen the store over a fresh connection pool and repeat the same capture
      // as a webhook retry, then admit a second head SHA on the same pull request.
      const reopenedDatabase = openTenantDatabase({
        connectionString: fixture.serviceConnectionString,
        schema: fixture.schema,
        maxConnections: 2,
        transactionTimeoutMs: 60_000,
      });
      try {
        const reopenedStore = openCommitSnapshotStore(reopenedDatabase);

        const retryReceipt = await reopenedStore.admit(
          {
            tenantId: seeded.tenantId,
            repositoryId: seeded.repositoryId,
            app: 'review',
            pullNumber,
            expectedHeadSha: firstHeadSha,
          },
          async () => firstCapture,
        );
        expect(retryReceipt.replayed).toBe(true);
        expect(retryReceipt.runId).toBe(firstReceipt.runId);
        expect(retryReceipt.snapshotId).toBe(firstReceipt.snapshotId);

        const secondCapture = buildCapture(seeded, pullNumber, secondHeadSha);
        const secondReceipt = await reopenedStore.admit(
          {
            tenantId: seeded.tenantId,
            repositoryId: seeded.repositoryId,
            app: 'review',
            pullNumber,
            expectedHeadSha: secondHeadSha,
          },
          async () => secondCapture,
        );
        expect(secondReceipt.replayed).toBe(false);
        expect(secondReceipt.runId).not.toBe(firstReceipt.runId);
        expect(secondReceipt.snapshotId).not.toBe(firstReceipt.snapshotId);

        const secondSnapshotRow = await readSnapshotRow(seeded.tenantId, secondReceipt.snapshotId);
        const secondRunRow = await readReviewRunRow(seeded.tenantId, secondReceipt.runId);
        expect(secondSnapshotRow.pull_request_id).toBe(firstSnapshotRow.pull_request_id);
        expect(secondRunRow.pull_request_id).toBe(firstRunRow.pull_request_id);
        expect(secondRunRow.idempotency_key).not.toBe(firstRunRow.idempotency_key);

        const secondCandidate = {
          tenantId: seeded.tenantId,
          installationId: secondSnapshotRow.capture_installation_id,
          pullRequestId: secondSnapshotRow.pull_request_id,
          headSha: secondSnapshotRow.head_sha,
        };
        const secondExpectedResolved = {
          ...secondCandidate,
          commitSnapshotId: secondReceipt.snapshotId,
        };
        const secondAdmitOnce = vi.fn(async () => ({
          status: 'reused' as const,
          runId: secondRunRow.id,
        }));

        await expect(
          recoverOpenPullRequestHead(secondCandidate, {
            resolveSnapshot: async () => secondExpectedResolved,
            admitOnce: secondAdmitOnce,
          }),
        ).resolves.toEqual({ status: 'reused', runId: secondRunRow.id });

        expect(secondAdmitOnce).toHaveBeenCalledExactlyOnceWith(
          secondRunRow.idempotency_key,
          secondExpectedResolved,
        );

        const allRuns = await fixture.postgres.admin.query<{
          id: string;
          idempotency_key: string;
        }>(
          `SELECT id, idempotency_key
           FROM ${fixture.table('review_runs')}
           WHERE tenant_id = $1 AND pull_request_id = $2
           ORDER BY created_at, id`,
          [seeded.tenantId, firstSnapshotRow.pull_request_id],
        );
        expect(allRuns.rows).toHaveLength(2);
        expect(new Set(allRuns.rows.map((row) => row.idempotency_key))).toEqual(
          new Set([firstRunRow.idempotency_key, secondRunRow.idempotency_key]),
        );
      } finally {
        await reopenedDatabase.close();
      }
    }, 60_000);

    it('never calls admitOnce when snapshot resolution returns a wrong installation', async () => {
      const pullNumber = 8;
      const store = openCommitSnapshotStore(fixture.database);
      const receipt = await store.admit(
        {
          tenantId: seeded.tenantId,
          repositoryId: seeded.repositoryId,
          app: 'review',
          pullNumber,
          expectedHeadSha: firstHeadSha,
        },
        async () => buildCapture(seeded, pullNumber, firstHeadSha),
      );
      const snapshotRow = await readSnapshotRow(seeded.tenantId, receipt.snapshotId);
      const candidate = {
        tenantId: seeded.tenantId,
        installationId: snapshotRow.capture_installation_id,
        pullRequestId: snapshotRow.pull_request_id,
        headSha: snapshotRow.head_sha,
      };
      const admitOnce = vi.fn(async () => ({
        status: 'reused' as const,
        runId: receipt.runId,
      }));

      await expect(
        recoverOpenPullRequestHead(candidate, {
          resolveSnapshot: async () => ({
            ...candidate,
            installationId: otherBinding.installationId,
            commitSnapshotId: receipt.snapshotId,
          }),
          admitOnce,
        }),
      ).resolves.toEqual({ status: 'snapshot-mismatch' });

      expect(admitOnce).not.toHaveBeenCalled();
    }, 60_000);
  },
);
