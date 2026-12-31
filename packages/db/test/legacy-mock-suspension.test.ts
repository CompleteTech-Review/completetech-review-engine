import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  openReviewExecutionStore,
  type ReviewExecutionOutcome,
  type ReviewExecutionSnapshot,
} from '../src/review-execution-store.js';
import { startInstallationLifecycleFixture } from './support/installation-lifecycle-fixture.js';

const enabled =
  process.env['DB_TESTS_REQUIRED'] === '1' || process.env['CTR_FIXTURE_TESTS'] === '1';
const head = 'a'.repeat(40);

function completed(snapshot: ReviewExecutionSnapshot): ReviewExecutionOutcome {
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
    decision: 'non_blocking',
    result: {
      ...identity,
      execution: { status: 'completed', agent: { key: 'mock-reviewer', version: '1.0.0' } },
      decision: { outcome: 'non_blocking' },
      findings: [],
    },
    publication: {
      ...identity,
      dryRun: true,
      writes: [],
      summary: {
        headSha: snapshot.headSha,
        decisionOutcome: 'non_blocking',
        checkConclusion: 'success',
      },
    },
  };
}

describe.skipIf(!enabled)('legacy full-text mock execution suspension gate', () => {
  it('blocks fresh legacy executions while suspended, preserves replay, and serializes with concurrent suspension', async () => {
    const fixture = await startInstallationLifecycleFixture();
    const control = fixture.store();
    const execution = openReviewExecutionStore(fixture.tenantDatabase);
    const requestFor = (runId: string, pullNumber: number) => ({
      tenantId: fixture.tenantId,
      runId,
      expectedHeadSha: head,
      expectedRepository: 'installation-org/example',
      expectedPullRequestNumber: pullNumber,
      configuration: {
        mode: 'mock' as const,
        model: 'ctr-mock/heuristic-v1' as const,
        configurationVersion: 'mock-v1' as const,
        timeoutMs: 1000,
      },
    });

    try {
      const initial = await control.read();
      expect(
        await control.apply({
          deliveryId: randomUUID(),
          expectedRevision: initial.revision,
          expectedBinding: initial,
          observation: fixture.observation(),
        }),
      ).toMatchObject({ status: 'applied', state: 'active' });

      const repository = await fixture.admin.query<{ id: string }>(
        `SELECT id FROM "${fixture.schema}".repositories WHERE tenant_id=$1 AND github_repo_id=301`,
        [fixture.tenantId],
      );
      const repositoryId = repository.rows[0]!.id;

      const seedLegacyRun = async (pullNumber: number) => {
        const pullRequestId = randomUUID();
        const snapshotId = randomUUID();
        const runId = randomUUID();
        await fixture.admin.query(
          `INSERT INTO "${fixture.schema}".pull_requests(id,tenant_id,repository_id,github_pr_number,title,author_login,base_ref,head_ref,state)
           VALUES($1,$2,$3,$4,'Legacy mock fixture','fixture-author','main',$5,'open')`,
          [pullRequestId, fixture.tenantId, repositoryId, pullNumber, `legacy-${pullNumber}`],
        );
        await fixture.admin.query(
          `INSERT INTO "${fixture.schema}".commit_snapshots(id,tenant_id,repository_id,pull_request_id,head_sha,files)
           VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
          [
            snapshotId,
            fixture.tenantId,
            repositoryId,
            pullRequestId,
            head,
            JSON.stringify([{ path: 'src/a.ts', content: 'export const a = 1;' }]),
          ],
        );
        await fixture.admin.query(
          `INSERT INTO "${fixture.schema}".review_runs(id,tenant_id,repository_id,pull_request_id,commit_snapshot_id,head_sha)
           VALUES($1,$2,$3,$4,$5,$6)`,
          [runId, fixture.tenantId, repositoryId, pullRequestId, snapshotId, head],
        );
        return runId;
      };

      const activeRunId = await seedLegacyRun(1);
      const blockedRunId = await seedLegacyRun(2);
      const racingRunId = await seedLegacyRun(3);

      // Active fixture: fresh legacy execution succeeds and persists evidence.
      const activeResult = await execution.run(requestFor(activeRunId, 1), async (snapshot) =>
        completed(snapshot),
      );
      expect(activeResult.outcome.status).toBe('completed');
      expect(activeResult.replayed).toBe(false);

      const baseline = await fixture.admin.query<{ events: number }>(
        `SELECT count(*)::int AS events FROM "${fixture.schema}".usage_events`,
      );
      const baselineEvents = baseline.rows[0]!.events;

      // Concurrent suspension committing while a fresh legacy execution waits on the installation lock.
      const suspensionClient = await fixture.admin.connect();
      let waitingAttempt: Promise<unknown> | undefined;
      let racingCallbackRan = false;
      try {
        await suspensionClient.query('BEGIN');
        await suspensionClient.query(
          `SELECT id FROM "${fixture.schema}".installations WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,
          [fixture.tenantId, fixture.installationId],
        );
        await suspensionClient.query(
          `UPDATE "${fixture.schema}".installations SET suspended_at=clock_timestamp() WHERE tenant_id=$1 AND id=$2`,
          [fixture.tenantId, fixture.installationId],
        );

        waitingAttempt = execution.run(requestFor(racingRunId, 3), async () => {
          racingCallbackRan = true;
          return completed({} as ReviewExecutionSnapshot);
        });
        const settled = expect(waitingAttempt).rejects.toMatchObject({ reason: 'unavailable' });

        // Wait until the execution attempt is blocked on the installation lock.
        let waiting = false;
        for (let attempt = 0; attempt < 50; attempt += 1) {
          const observed = await fixture.admin.query<{ count: number }>(
            `SELECT count(*)::int AS count
             FROM pg_stat_activity
             WHERE usename='lifecycle_review_service' AND wait_event_type='Lock' AND state='active'`,
          );
          if (observed.rows[0]!.count >= 1) {
            waiting = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        expect(waiting).toBe(true);

        await suspensionClient.query('COMMIT');
        await settled;
      } catch (error) {
        await suspensionClient.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        suspensionClient.release();
      }
      expect(racingCallbackRan).toBe(false);

      // Suspended fixture: already-committed receipt still replays without invoking callback.
      let replayCallbackRan = false;
      const replayed = await execution.run(requestFor(activeRunId, 1), async () => {
        replayCallbackRan = true;
        return completed({} as ReviewExecutionSnapshot);
      });
      expect(replayCallbackRan).toBe(false);
      expect(replayed.replayed).toBe(true);
      expect(replayed.evidenceDigest).toBe(activeResult.evidenceDigest);
      expect(replayed.outcome).toEqual(activeResult.outcome);

      // Suspended fixture: fresh legacy execution is blocked with no evidence or usage.
      let blockedCallbackRan = false;
      await expect(
        execution.run(requestFor(blockedRunId, 2), async () => {
          blockedCallbackRan = true;
          return completed({} as ReviewExecutionSnapshot);
        }),
      ).rejects.toMatchObject({ reason: 'unavailable' });
      expect(blockedCallbackRan).toBe(false);

      const whileSuspended = await fixture.admin.query<{
        events: number;
        blockedEvidence: number;
        racingEvidence: number;
      }>(
        `SELECT (SELECT count(*)::int FROM "${fixture.schema}".usage_events) AS events,
                (SELECT count(*)::int FROM "${fixture.schema}".review_execution_evidence WHERE review_run_id=$1) AS "blockedEvidence",
                (SELECT count(*)::int FROM "${fixture.schema}".review_execution_evidence WHERE review_run_id=$2) AS "racingEvidence"`,
        [blockedRunId, racingRunId],
      );
      expect(whileSuspended.rows[0]).toEqual({
        events: baselineEvents,
        blockedEvidence: 0,
        racingEvidence: 0,
      });

      const unstarted = await fixture.admin.query<{
        id: string;
        status: string;
        decision: string | null;
        started_at: Date | null;
        completed_at: Date | null;
      }>(
        `SELECT id,status,decision,started_at,completed_at
         FROM "${fixture.schema}".review_runs
         WHERE tenant_id=$1 AND id = ANY($2::uuid[])
         ORDER BY id`,
        [fixture.tenantId, [blockedRunId, racingRunId]],
      );
      for (const row of unstarted.rows) {
        expect(row).toMatchObject({
          status: 'admitted',
          decision: null,
          started_at: null,
          completed_at: null,
        });
      }

      // Resumed fixture: authoritative active observation restores execution.
      const beforeResume = await control.read();
      expect(
        await control.apply({
          deliveryId: randomUUID(),
          expectedRevision: beforeResume.revision,
          expectedBinding: beforeResume,
          observation: fixture.observation(),
        }),
      ).toMatchObject({ status: 'applied', state: 'active' });

      const resumedResult = await execution.run(requestFor(blockedRunId, 2), async (snapshot) =>
        completed(snapshot),
      );
      expect(resumedResult.outcome.status).toBe('completed');
      expect(resumedResult.replayed).toBe(false);

      let resumedReplayCallbackRan = false;
      const resumedReplay = await execution.run(requestFor(blockedRunId, 2), async () => {
        resumedReplayCallbackRan = true;
        return completed({} as ReviewExecutionSnapshot);
      });
      expect(resumedReplayCallbackRan).toBe(false);
      expect(resumedReplay.replayed).toBe(true);
      expect(resumedReplay.evidenceDigest).toBe(resumedResult.evidenceDigest);
    } finally {
      await fixture.close();
    }
  }, 60_000);
});
