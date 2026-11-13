import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  openReviewExecutionStore,
  type MockExecutionConfiguration,
  type ReviewExecutionOutcome,
  type ReviewExecutionSnapshot,
} from '../src/review-execution-store.js';
import { startReviewExecutionFixture } from './support/review-execution-fixture.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const configuration: MockExecutionConfiguration = {
  mode: 'mock',
  model: 'ctr-mock/heuristic-v1',
  configurationVersion: 'mock-v1',
  timeoutMs: 1000,
};

// Synthetic contract DTOs test the database boundary, not pipeline correctness.
function completed(
  snapshot: ReviewExecutionSnapshot,
  decision: 'blocking' | 'non_blocking' = 'non_blocking',
): ReviewExecutionOutcome {
  const runId = createHash('sha256')
    .update(
      [
        snapshot.tenantId,
        snapshot.repository.toLowerCase(),
        snapshot.pullRequestNumber,
        snapshot.headSha,
      ].join(':'),
    )
    .digest('hex')
    .slice(0, 32);
  const identity = {
    tenantId: snapshot.tenantId,
    repository: snapshot.repository,
    pullRequestNumber: snapshot.pullRequestNumber,
    headSha: snapshot.headSha,
    runId,
  };
  return {
    status: 'completed',
    decision,
    result: {
      ...identity,
      execution: { status: 'completed', agent: { key: 'mock-reviewer', version: '1.0.0' } },
      decision: { outcome: decision },
      findings: [],
    },
    publication: {
      ...identity,
      dryRun: true,
      writes: [],
      summary: {
        headSha: snapshot.headSha,
        decisionOutcome: decision,
        checkConclusion: decision === 'blocking' ? 'failure' : 'success',
      },
    },
  };
}

describe.skipIf(!enabled)(
  'durable mock review execution with real tenant service credentials',
  () => {
    let fixture: Awaited<ReturnType<typeof startReviewExecutionFixture>>;
    let store: ReturnType<typeof openReviewExecutionStore>;
    beforeAll(async () => {
      fixture = await startReviewExecutionFixture();
      store = openReviewExecutionStore(fixture.database);
    }, 30_000);
    afterAll(async () => {
      await fixture?.close();
    });

    it('persists exact input/config/result before terminal state and replays without executing again', async () => {
      const run = await fixture.seed();
      const operation = vi.fn(async (snapshot: ReviewExecutionSnapshot) => completed(snapshot));
      const first = await store.run({ ...run, configuration }, operation);
      const retry = await store.run({ ...run, configuration }, operation);
      expect(first.replayed).toBe(false);
      expect(retry).toEqual({ ...first, replayed: true });
      expect(operation).toHaveBeenCalledTimes(1);
      const rows = await fixture.postgres.admin.query(
        `SELECT r.status,r.decision,e.input_document,e.configuration,e.outcome,e.evidence_digest FROM ${fixture.table('review_runs')} r JOIN ${fixture.table('review_execution_evidence')} e ON e.review_run_id=r.id AND e.tenant_id=r.tenant_id WHERE r.id=$1`,
        [run.runId],
      );
      expect(rows.rows[0]).toMatchObject({
        status: 'completed',
        decision: 'non_blocking',
        configuration,
        outcome: first.outcome,
        evidence_digest: first.evidenceDigest,
        input_document: { tenantId: run.tenantId, headSha: run.expectedHeadSha },
      });
      expect(Object.isFrozen(operation.mock.calls[0]?.[0].files)).toBe(true);
    });

    it('serializes concurrent delivery callbacks and commits one receipt', async () => {
      const run = await fixture.seed();
      const operation = vi.fn(async (snapshot: ReviewExecutionSnapshot) => {
        await new Promise((resolve) => setTimeout(resolve, 30));
        return completed(snapshot);
      });
      const results = await Promise.all([
        store.run({ ...run, configuration }, operation),
        store.run({ ...run, configuration }, operation),
      ]);
      expect(operation).toHaveBeenCalledTimes(1);
      expect(results.map((r) => r.replayed).sort()).toEqual([false, true]);
    });

    it('rejects a changed configuration or mutated snapshot on replay', async () => {
      const run = await fixture.seed();
      await store.run({ ...run, configuration }, async (s) => completed(s));
      await expect(
        store.run({ ...run, configuration: { ...configuration, timeoutMs: 999 } }, async (s) =>
          completed(s),
        ),
      ).rejects.toMatchObject({ reason: 'conflict' });
      await fixture.postgres.admin.query(
        `UPDATE ${fixture.table('commit_snapshots')} SET files=$1::jsonb WHERE id=$2`,
        [JSON.stringify([{ path: 'src/a.ts', content: 'changed' }]), run.snapshotId],
      );
      await expect(
        store.run({ ...run, configuration }, async (s) => completed(s)),
      ).rejects.toMatchObject({ reason: 'conflict' });
    });

    it('preserves identity metadata while excluding a removed file from the scanner projection', async () => {
      const source = [
        {
          filename: 'src/a.ts',
          status: 'modified',
          sha: createHash('sha1')
            .update(`blob ${Buffer.byteLength('export const a = 1;')}\0export const a = 1;`)
            .digest('hex'),
          additions: 1,
          deletions: 0,
          changes: 1,
          content: 'export const a = 1;',
        },
        {
          filename: 'src/deleted.ts',
          status: 'removed',
          sha: 'c'.repeat(40),
          additions: 0,
          deletions: 1,
          changes: 1,
          content: null,
        },
      ];
      const run = await fixture.seed(source);
      await store.run({ ...run, configuration }, async (snapshot) => {
        expect(snapshot.sourceFiles).toEqual(source);
        expect(snapshot.files).toEqual([{ path: 'src/a.ts', content: 'export const a = 1;' }]);
        return completed(snapshot);
      });
    });

    it.each(
      [
        [{ filename: 'src/a.ts', status: 'modified', sha: 'b'.repeat(40), content: null }],
        [{ path: '../escape.ts', content: 'x' }],
        [{ filename: 'a.ts', status: 'removed', sha: 'b'.repeat(40), content: 'not removed' }],
        [{ filename: 'a.ts', status: 'modified', sha: 'b'.repeat(40), content: 'wrong blob' }],
        [
          { path: 'a.ts', content: 'x' },
          { path: 'a.ts', content: 'y' },
        ],
        [{ path: 'large.ts', content: 'x'.repeat(524289) }],
      ].map((files) => [files]),
    )(
      'rejects unsupported or ambiguous stored input before calling the pipeline %#',
      async (files) => {
        const run = await fixture.seed(files);
        const operation = vi.fn(async (s: ReviewExecutionSnapshot) => completed(s));
        await expect(store.run({ ...run, configuration }, operation)).rejects.toMatchObject({
          reason: 'invalid_input',
        });
        expect(operation).not.toHaveBeenCalled();
      },
    );

    it('does not execute cross-tenant, absent or stale-head runs', async () => {
      const run = await fixture.seed();
      const other = await fixture.seed();
      const operation = vi.fn(async (s: ReviewExecutionSnapshot) => completed(s));
      for (const request of [
        { ...run, tenantId: other.tenantId },
        { ...run, runId: randomUUID() },
        { ...run, expectedHeadSha: 'd'.repeat(40) },
        { ...run, expectedRepository: 'wrong/repository' },
        { ...run, expectedPullRequestNumber: 2 },
      ]) {
        await expect(store.run({ ...request, configuration }, operation)).rejects.toMatchObject({
          reason: 'missing_run',
        });
      }
      expect(operation).not.toHaveBeenCalled();
    });

    it('treats a blocking finding as completed evaluation, not failed execution', async () => {
      const run = await fixture.seed();
      const receipt = await store.run({ ...run, configuration }, async (s) =>
        completed(s, 'blocking'),
      );
      expect(receipt.outcome.status).toBe('completed');
      const result = await fixture.postgres.admin.query(
        `SELECT status,decision FROM ${fixture.table('review_runs')} WHERE id=$1`,
        [run.runId],
      );
      expect(result.rows).toEqual([{ status: 'completed', decision: 'blocking' }]);
    });

    it.each([
      ['failed', 'failed', 'execution_failed'],
      ['cancelled', 'cancelled', 'execution_cancelled'],
      ['timed_out', 'failed', 'execution_timed_out'],
      ['incomplete', 'blocked', 'execution_incomplete'],
    ] as const)(
      'persists %s execution with inconclusive decision',
      async (status, storedStatus, reason) => {
        const run = await fixture.seed();
        const receipt = await store.run({ ...run, configuration }, async () => ({
          status,
          decision: 'incomplete',
          result: null,
          publication: null,
          reason,
        }));
        expect(receipt.outcome.status).toBe(status);
        const result = await fixture.postgres.admin.query(
          `SELECT status,decision FROM ${fixture.table('review_runs')} WHERE id=$1`,
          [run.runId],
        );
        expect(result.rows).toEqual([{ status: storedStatus, decision: 'incomplete' }]);
      },
    );

    it('rolls back run state and evidence together when the callback or receipt write fails', async () => {
      const first = await fixture.seed();
      await expect(
        store.run({ ...first, configuration }, async () => {
          throw new Error('synthetic callback failure');
        }),
      ).rejects.toThrow();
      const second = await fixture.seed();
      await fixture.postgres.admin.query(
        `REVOKE INSERT ON ${fixture.table('review_execution_evidence')} FROM mock_execution_service`,
      );
      try {
        await expect(
          store.run({ ...second, configuration }, async (s) => completed(s)),
        ).rejects.toThrow();
      } finally {
        await fixture.postgres.admin.query(
          `GRANT INSERT ON ${fixture.table('review_execution_evidence')} TO mock_execution_service`,
        );
      }
      const result = await fixture.postgres.admin.query(
        `SELECT r.status,r.decision,e.review_run_id FROM ${fixture.table('review_runs')} r LEFT JOIN ${fixture.table('review_execution_evidence')} e ON e.review_run_id=r.id WHERE r.id=ANY($1::uuid[])`,
        [[first.runId, second.runId]],
      );
      expect(result.rows).toHaveLength(2);
      expect(
        result.rows.every(
          (r) => r.status === 'admitted' && r.decision === null && r.review_run_id === null,
        ),
      ).toBe(true);
    });

    it('rolls back when cancellation arrives before persistence, without reporting completion', async () => {
      const run = await fixture.seed();
      const controller = new AbortController();
      await expect(
        store.run({ ...run, configuration, signal: controller.signal }, async (s) => {
          controller.abort();
          return completed(s);
        }),
      ).rejects.toThrow();
      const result = await fixture.postgres.admin.query(
        `SELECT status,decision FROM ${fixture.table('review_runs')} WHERE id=$1`,
        [run.runId],
      );
      expect(result.rows).toEqual([{ status: 'admitted', decision: null }]);
    });

    it('rejects any failed execution masquerading as a passing outcome', async () => {
      const run = await fixture.seed();
      await expect(
        store.run({ ...run, configuration }, async () => ({
          status: 'failed',
          decision: 'non_blocking',
          result: null,
          publication: null,
          reason: 'execution_failed',
        })),
      ).rejects.toMatchObject({ reason: 'invalid_outcome' });
    });

    it('keeps receipt updates/deletes immutable and tenant reads isolated', async () => {
      const run = await fixture.seed();
      const other = await fixture.seed();
      await store.run({ ...run, configuration }, async (s) => completed(s));
      const rows = await fixture.database.transaction(other.tenantId, (q) =>
        q.query('SELECT * FROM review_execution_evidence'),
      );
      expect(rows.rows).toEqual([]);
      await expect(
        fixture.postgres.admin.query(
          `UPDATE ${fixture.table('review_execution_evidence')} SET decision='blocking' WHERE review_run_id=$1`,
          [run.runId],
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        fixture.postgres.admin.query(
          `DELETE FROM ${fixture.table('review_execution_evidence')} WHERE review_run_id=$1`,
          [run.runId],
        ),
      ).rejects.toMatchObject({ code: '23514' });
    });
  },
);
