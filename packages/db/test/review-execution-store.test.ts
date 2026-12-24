import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  openReviewExecutionStore,
  ReviewExecutionStoreError,
  type MockExecutionConfiguration,
  type ReviewExecutionOutcome,
  type ReviewExecutionSnapshot,
} from '../src/review-execution-store.js';
import type { TenantDatabase } from '../src/tenant-database.js';
import { startReviewExecutionFixture } from './support/review-execution-fixture.js';

const enabled =
  process.env['DB_TESTS_REQUIRED'] === '1' || process.env['CTR_FIXTURE_TESTS'] === '1';
const configuration: MockExecutionConfiguration = {
  mode: 'mock',
  model: 'ctr-mock/heuristic-v1',
  configurationVersion: 'mock-v1',
  timeoutMs: 1000,
};

// Synthetic contract DTOs test the database boundary, not pipeline correctness.
function completed(
  snapshot: ReviewExecutionSnapshot,
  decision: ReviewExecutionOutcome['decision'] = 'non_blocking',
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
        checkConclusion:
          decision === 'incomplete'
            ? 'action_required'
            : decision === 'blocking'
              ? 'failure'
              : 'success',
      },
    },
  };
}

describe.skipIf(!enabled)(
  'durable mock review execution with real tenant service credentials',
  () => {
    let fixture: Awaited<ReturnType<typeof startReviewExecutionFixture>>;
    let store: ReturnType<typeof openReviewExecutionStore>;
    const observedGuards: ReviewExecutionStoreError['reason'][] = [];

    // Observe the store exception inside the real transaction callback. The actual
    // factory still sanitizes it before returning through the public API; no test
    // adapter unwraps or replaces that security boundary.
    async function expectGuardFailure(
      operation: () => Promise<unknown>,
      reason: ReviewExecutionStoreError['reason'],
    ): Promise<void> {
      const prior = observedGuards.length;
      await expect(operation()).rejects.toMatchObject({
        name: 'TenantDatabaseError',
        reason: 'unavailable',
        message: 'Tenant database unavailable',
      });
      expect(observedGuards.slice(prior)).toEqual([reason]);
    }

    async function persistedRun(runId: string) {
      const result = await fixture.postgres.admin.query(
        `SELECT r.status,r.decision,r.started_at,r.completed_at,e.input_document,
                e.configuration,e.outcome,e.evidence_digest
         FROM ${fixture.table('review_runs')} r
         LEFT JOIN ${fixture.table('review_execution_evidence')} e
           ON e.review_run_id=r.id AND e.tenant_id=r.tenant_id
         WHERE r.id=$1`,
        [runId],
      );
      expect(result.rows).toHaveLength(1);
      return result.rows[0];
    }

    async function expectUnstarted(runId: string): Promise<void> {
      expect(await persistedRun(runId)).toEqual({
        status: 'admitted',
        decision: null,
        started_at: null,
        completed_at: null,
        input_document: null,
        configuration: null,
        outcome: null,
        evidence_digest: null,
      });
    }
    beforeAll(async () => {
      fixture = await startReviewExecutionFixture();
      const observedDatabase: TenantDatabase = {
        close: () => fixture.database.close(),
        transaction(tenantId, operation, signal) {
          return fixture.database.transaction(
            tenantId,
            async (queries) => {
              try {
                return await operation(queries);
              } catch (error) {
                if (error instanceof ReviewExecutionStoreError) observedGuards.push(error.reason);
                throw error;
              }
            },
            signal,
          );
        },
      };
      store = openReviewExecutionStore(observedDatabase);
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

    it.each(['admitted', 'queued'])('refuses premature decisions on %s runs', async (status) => {
      const run = await fixture.seed();
      await fixture.postgres.admin.query(
        `UPDATE ${fixture.table('review_runs')} SET status=$1,decision='non_blocking' WHERE id=$2`,
        [status, run.runId],
      );
      const before = await persistedRun(run.runId);
      const operation = vi.fn(async (snapshot: ReviewExecutionSnapshot) => completed(snapshot));
      await expectGuardFailure(() => store.run({ ...run, configuration }, operation), 'conflict');
      expect(operation).not.toHaveBeenCalled();
      expect(await persistedRun(run.runId)).toEqual(before);
    });

    it('preserves a completed but inconclusive evaluation from the queue on replay', async () => {
      const run = await fixture.seed();
      await fixture.postgres.admin.query(
        `UPDATE ${fixture.table('review_runs')} SET status='queued' WHERE id=$1`,
        [run.runId],
      );
      const operation = vi.fn(async (snapshot: ReviewExecutionSnapshot) =>
        completed(snapshot, 'incomplete'),
      );
      const first = await store.run({ ...run, configuration }, operation);
      expect(await persistedRun(run.runId)).toMatchObject({
        status: 'completed',
        decision: 'incomplete',
      });
      expect(await store.run({ ...run, configuration }, operation)).toEqual({
        ...first,
        replayed: true,
      });
      expect(operation).toHaveBeenCalledTimes(1);
    });

    it.each(['running', 'failed', 'completed'])(
      'cannot restart %s runs without a receipt',
      async (status) => {
        const run = await fixture.seed();
        await fixture.postgres.admin.query(
          `UPDATE ${fixture.table('review_runs')} SET status=$1 WHERE id=$2`,
          [status, run.runId],
        );
        const operation = vi.fn(async (snapshot: ReviewExecutionSnapshot) => completed(snapshot));
        await expectGuardFailure(() => store.run({ ...run, configuration }, operation), 'conflict');
        expect(operation).not.toHaveBeenCalled();
        expect(await persistedRun(run.runId)).toMatchObject({ status, outcome: null });
      },
    );

    it('rejects a completed evaluation with a contradictory execution reason', async () => {
      const run = await fixture.seed();
      await expectGuardFailure(
        () =>
          store.run({ ...run, configuration }, async (snapshot) => ({
            ...completed(snapshot),
            reason: 'execution_timed_out',
          })),
        'invalid_outcome',
      );
      await expectUnstarted(run.runId);
    });

    it('records execution and receipt timestamps after delayed work', async () => {
      const run = await fixture.seed();
      await store.run({ ...run, configuration }, async (snapshot) => {
        await new Promise((resolve) => setTimeout(resolve, 250));
        return completed(snapshot);
      });
      const result = await fixture.postgres.admin.query(
        `SELECT EXTRACT(EPOCH FROM (r.completed_at - r.started_at)) AS duration,
                EXTRACT(EPOCH FROM (e.created_at - r.started_at)) AS receipt_delay,
                e.created_at <= r.completed_at AS receipt_before_completion
         FROM ${fixture.table('review_runs')} r
         JOIN ${fixture.table('review_execution_evidence')} e
           ON e.review_run_id=r.id AND e.tenant_id=r.tenant_id
         WHERE r.id=$1`,
        [run.runId],
      );
      expect(result.rows).toHaveLength(1);
      expect(Number(result.rows[0].duration)).toBeGreaterThanOrEqual(0.2);
      expect(Number(result.rows[0].receipt_delay)).toBeGreaterThanOrEqual(0.2);
      expect(result.rows[0].receipt_before_completion).toBe(true);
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
      const operation = vi.fn(async (snapshot: ReviewExecutionSnapshot) => completed(snapshot));
      await store.run({ ...run, configuration }, operation);
      const committed = await persistedRun(run.runId);
      await expectGuardFailure(
        () => store.run({ ...run, configuration: { ...configuration, timeoutMs: 999 } }, operation),
        'conflict',
      );
      expect(operation).toHaveBeenCalledTimes(1);
      expect(await persistedRun(run.runId)).toEqual(committed);
      await fixture.postgres.admin.query(
        `UPDATE ${fixture.table('commit_snapshots')} SET files=$1::jsonb WHERE id=$2`,
        [JSON.stringify([{ path: 'src/a.ts', content: 'changed' }]), run.snapshotId],
      );
      await expectGuardFailure(() => store.run({ ...run, configuration }, operation), 'conflict');
      expect(operation).toHaveBeenCalledTimes(1);
      expect(await persistedRun(run.runId)).toEqual(committed);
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
        await expectGuardFailure(
          () => store.run({ ...run, configuration }, operation),
          'invalid_input',
        );
        expect(operation).not.toHaveBeenCalled();
        await expectUnstarted(run.runId);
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
        await expectGuardFailure(
          () => store.run({ ...request, configuration }, operation),
          'missing_run',
        );
        expect(operation).not.toHaveBeenCalled();
        await expectUnstarted(run.runId);
        await expectUnstarted(other.runId);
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
        const operation = vi.fn(async (): Promise<ReviewExecutionOutcome> => ({
          status,
          decision: 'incomplete',
          result: null,
          publication: null,
          reason,
        }));
        const receipt = await store.run({ ...run, configuration }, operation);
        expect(receipt.outcome.status).toBe(status);
        expect(receipt.outcome.reason).toBe(reason);
        expect(await store.run({ ...run, configuration }, operation)).toEqual({
          ...receipt,
          replayed: true,
        });
        expect(operation).toHaveBeenCalledTimes(1);
        const result = await fixture.postgres.admin.query(
          `SELECT status,decision FROM ${fixture.table('review_runs')} WHERE id=$1`,
          [run.runId],
        );
        expect(result.rows).toEqual([{ status: storedStatus, decision: 'incomplete' }]);
      },
    );

    it.each([
      ['failed', 'incomplete'],
      ['completed', 'blocking'],
    ])('rejects a replay if the run row diverges to %s/%s', async (status, decision) => {
      const run = await fixture.seed();
      const operation = vi.fn(async (snapshot: ReviewExecutionSnapshot) => completed(snapshot));
      const first = await store.run({ ...run, configuration }, operation);
      await fixture.postgres.admin.query(
        `UPDATE ${fixture.table('review_runs')} SET status=$1,decision=$2 WHERE id=$3`,
        [status, decision, run.runId],
      );
      await expectGuardFailure(() => store.run({ ...run, configuration }, operation), 'conflict');
      expect(operation).toHaveBeenCalledTimes(1);
      expect(await persistedRun(run.runId)).toMatchObject({
        status,
        decision,
        evidence_digest: first.evidenceDigest,
      });
    });

    it('rolls back run state and evidence together when the callback or receipt write fails', async () => {
      const first = await fixture.seed();
      const failedOperation = vi.fn(async (): Promise<ReviewExecutionOutcome> => {
        throw new Error('synthetic callback failure');
      });
      await expect(store.run({ ...first, configuration }, failedOperation)).rejects.toMatchObject({
        name: 'TenantDatabaseError',
        reason: 'unavailable',
        message: 'Tenant database unavailable',
      });
      expect(failedOperation).toHaveBeenCalledTimes(1);
      const second = await fixture.seed();
      await fixture.postgres.admin.query(
        `REVOKE INSERT ON ${fixture.table('review_execution_evidence')} FROM mock_execution_service`,
      );
      const rejectedWriteOperation = vi.fn(async (snapshot: ReviewExecutionSnapshot) =>
        completed(snapshot),
      );
      try {
        await expect(
          store.run({ ...second, configuration }, rejectedWriteOperation),
        ).rejects.toMatchObject({
          name: 'TenantDatabaseError',
          reason: 'unavailable',
          message: 'Tenant database unavailable',
        });
        expect(rejectedWriteOperation).toHaveBeenCalledTimes(1);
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
      const operation = vi.fn(async (snapshot: ReviewExecutionSnapshot) => {
        controller.abort();
        return completed(snapshot);
      });
      await expect(
        store.run({ ...run, configuration, signal: controller.signal }, operation),
      ).rejects.toMatchObject({
        name: 'TenantDatabaseError',
        reason: 'unavailable',
        message: 'Tenant database unavailable',
      });
      expect(operation).toHaveBeenCalledTimes(1);
      const result = await fixture.postgres.admin.query(
        `SELECT status,decision FROM ${fixture.table('review_runs')} WHERE id=$1`,
        [run.runId],
      );
      expect(result.rows).toEqual([{ status: 'admitted', decision: null }]);
    });

    it('rejects any failed execution masquerading as a passing outcome', async () => {
      const run = await fixture.seed();
      const operation = vi.fn(async (): Promise<ReviewExecutionOutcome> => ({
        status: 'failed',
        decision: 'non_blocking',
        result: null,
        publication: null,
        reason: 'execution_failed',
      }));
      await expectGuardFailure(
        () => store.run({ ...run, configuration }, operation),
        'invalid_outcome',
      );
      expect(operation).toHaveBeenCalledTimes(1);
      await expectUnstarted(run.runId);
    });

    it('prevents the nonsuperuser table owner from direct and cascading truncation', async () => {
      const run = await fixture.seed();
      await store.run({ ...run, configuration }, async (snapshot) => completed(snapshot));
      const owner = fixture.postgres.worker;
      const role = await owner.query(
        `SELECT current_user, rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user`,
      );
      expect(role.rows[0]).toMatchObject({ rolsuper: false, rolbypassrls: false });
      const ownership = await owner.query(
        `SELECT pg_get_userbyid(relowner) AS owner FROM pg_class WHERE oid=$1::regclass`,
        [fixture.table('review_execution_evidence')],
      );
      expect(ownership.rows[0].owner).toBe(role.rows[0].current_user);
      // A disposable parent isolates the receipt's own CASCADE guard from other protected tables.
      await owner.query(
        `CREATE TABLE ${fixture.table('receipt_truncate_parent')} (id integer PRIMARY KEY)`,
      );
      await owner.query(
        `ALTER TABLE ${fixture.table('review_execution_evidence')} ADD COLUMN test_parent integer REFERENCES ${fixture.table('receipt_truncate_parent')}(id)`,
      );
      for (const sql of [
        `TRUNCATE ${fixture.table('review_execution_evidence')}`,
        `TRUNCATE ${fixture.table('receipt_truncate_parent')} CASCADE`,
      ]) {
        await expect(owner.query(sql)).rejects.toMatchObject({
          code: '23514',
          message: 'review execution evidence is immutable',
        });
        const rows = await fixture.postgres.admin.query(
          `SELECT count(*)::int AS count FROM ${fixture.table('review_execution_evidence')} WHERE review_run_id=$1`,
          [run.runId],
        );
        expect(rows.rows[0].count).toBe(1);
      }
      const replay = await store.run({ ...run, configuration }, async () => {
        throw new Error('unexpected execution');
      });
      expect(replay.replayed).toBe(true);
      // The destructive inverse is for disposable databases; verify it drops both
      // table and function, then roll back so this shared fixture retains evidence.
      const client = await owner.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SET LOCAL search_path TO "${fixture.schema}", public`);
        const down = readFileSync(
          new URL('../migrations/0024_review_execution_evidence.down.sql', import.meta.url),
          'utf8',
        );
        await client.query(down);
        const result = await client.query(
          `SELECT to_regclass($1) AS receipt, to_regprocedure($2) AS guard`,
          [
            `${fixture.schema}.review_execution_evidence`,
            `${fixture.schema}.prevent_review_execution_evidence_mutation()`,
          ],
        );
        expect(result.rows[0]).toEqual({ receipt: null, guard: null });
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
      expect(
        (
          await store.run({ ...run, configuration }, async () => {
            throw new Error('unexpected execution');
          })
        ).replayed,
      ).toBe(true);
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
