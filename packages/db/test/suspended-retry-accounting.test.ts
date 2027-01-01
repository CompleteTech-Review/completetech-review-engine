import { createHash, randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { openCommitSnapshotStore } from '../src/commit-snapshot-store.js';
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

describe.skipIf(!enabled)('suspended retry accounting gap', () => {
  let cleanup: (() => Promise<void>) | undefined;

  afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
  });

  it('rolls back an interrupted attempt, blocks retry across suspension and replay, and keeps non-developer accounting stable after resumption', async () => {
    const fixture = await startInstallationLifecycleFixture();
    cleanup = fixture.close;
    const control = fixture.store();
    const admission = openCommitSnapshotStore(fixture.tenantDatabase);
    const execution = openReviewExecutionStore(fixture.tenantDatabase);
    let repositoryId = '';

    const captureFor = (pullNumber: number) => {
      const capture = {
        schemaVersion: 1 as const,
        app: 'review' as const,
        installationId: 101,
        repositoryId: 301,
        owner: 'installation-org',
        repo: 'example',
        pullNumber,
        headSha: head,
        baseSha: 'b'.repeat(40),
        mergeBaseSha: 'c'.repeat(40),
        files: [],
        diff: '',
      };
      return {
        ...capture,
        contentHash: createHash('sha256').update(JSON.stringify(capture)).digest('hex'),
      };
    };

    const admit = (pullNumber: number) =>
      admission.admit(
        {
          tenantId: fixture.tenantId,
          repositoryId,
          app: 'review',
          pullNumber,
          expectedHeadSha: head,
        },
        async () => ({
          snapshot: captureFor(pullNumber),
          pullRequest: {
            title: 'Suspended retry accounting fixture',
            authorLogin: 'fixture-author',
            baseRef: 'main',
            headRef: `topic-${pullNumber}`,
            state: 'open',
          },
        }),
      );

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

    const readCounts = async (interruptedRunId: string, resumedRunId?: string) => {
      const result = await fixture.admin.query<{
        receipts: number;
        reservations: number;
        events: number;
        interruptedEvidence: number;
        resumedEvidence: number;
      }>(
        `SELECT (SELECT count(*)::int FROM "${fixture.schema}".installation_lifecycle_receipts) AS receipts,
                (SELECT count(*)::int FROM "${fixture.schema}".usage_reservations WHERE tenant_id=$1) AS reservations,
                (SELECT count(*)::int FROM "${fixture.schema}".usage_events WHERE tenant_id=$1) AS events,
                (SELECT count(*)::int FROM "${fixture.schema}".review_execution_evidence WHERE tenant_id=$1 AND review_run_id=$2) AS "interruptedEvidence",
                (SELECT count(*)::int FROM "${fixture.schema}".review_execution_evidence WHERE tenant_id=$1 AND review_run_id=$3) AS "resumedEvidence"`,
        [fixture.tenantId, interruptedRunId, resumedRunId ?? randomUUID()],
      );
      return result.rows[0]!;
    };

    try {
      // Activate the already-provisioned installation binding.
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
      repositoryId = repository.rows[0]!.id;

      // Admit and fund a capture on the already-bound repository.
      const interrupted = await admit(7);
      const account = await fixture.admin.query<{ id: string }>(
        `INSERT INTO "${fixture.schema}".usage_ledger_accounts(tenant_id,review_unit_balance,safety_reserve_units)
         VALUES($1,10,0) RETURNING id`,
        [fixture.tenantId],
      );
      await fixture.admin.query(
        `INSERT INTO "${fixture.schema}".usage_reservations(id,tenant_id,account_id,review_run_id,idempotency_key,requested_units,requested_cost_micros)
         VALUES($1,$2,$3,$4,$5,1,0)`,
        [
          randomUUID(),
          fixture.tenantId,
          account.rows[0]!.id,
          interrupted.runId,
          `interrupted:${interrupted.runId}`,
        ],
      );

      const preAttemptRun = await fixture.admin.query<{
        status: string;
        decision: string | null;
        startedAt: Date | null;
      }>(
        `SELECT status, decision, started_at AS "startedAt"
         FROM "${fixture.schema}".review_runs
         WHERE tenant_id=$1 AND id=$2`,
        [fixture.tenantId, interrupted.runId],
      );
      const beforeAttempt = await readCounts(interrupted.runId);
      expect(beforeAttempt).toMatchObject({
        reservations: 1,
        events: 0,
        interruptedEvidence: 0,
      });

      // Interrupt the mock execution attempt before its receipt commits.
      let attemptCalls = 0;
      await expect(
        execution.run(requestFor(interrupted.runId, 7), async () => {
          attemptCalls += 1;
          throw new Error('simulated interruption before receipt commit');
        }),
      ).rejects.toThrow('simulated interruption before receipt commit');
      expect(attemptCalls).toBe(1);

      const afterRollbackRun = await fixture.admin.query<{
        status: string;
        decision: string | null;
        startedAt: Date | null;
      }>(
        `SELECT status, decision, started_at AS "startedAt"
         FROM "${fixture.schema}".review_runs
         WHERE tenant_id=$1 AND id=$2`,
        [fixture.tenantId, interrupted.runId],
      );
      expect(afterRollbackRun.rows[0]).toEqual(preAttemptRun.rows[0]);
      expect(await readCounts(interrupted.runId)).toEqual(beforeAttempt);

      // Apply suspension before the interrupted attempt is retried.
      const beforeSuspend = await control.read();
      const suspendDeliveryId = randomUUID();
      const suspension = fixture.observation({
        state: 'suspended',
        suspendedAt: '2026-11-13T12:00:00.000Z',
        repositories: [],
      });
      const expectedSuspendedRevision = String(Number(beforeSuspend.revision) + 1);
      expect(
        await control.apply({
          deliveryId: suspendDeliveryId,
          expectedRevision: beforeSuspend.revision,
          expectedBinding: beforeSuspend,
          observation: suspension,
        }),
      ).toEqual({
        status: 'applied',
        revision: expectedSuspendedRevision,
        state: 'suspended',
      });

      // Retry through a fresh execution store instance while suspended.
      const freshExecution = openReviewExecutionStore(fixture.tenantDatabase);
      let suspendedRetryCalls = 0;
      await expect(
        freshExecution.run(requestFor(interrupted.runId, 7), async () => {
          suspendedRetryCalls += 1;
          return completed({} as ReviewExecutionSnapshot);
        }),
      ).rejects.toMatchObject({ name: 'TenantDatabaseError', reason: 'unavailable' });
      expect(suspendedRetryCalls).toBe(0);

      const afterSuspendedRetry = await readCounts(interrupted.runId);
      expect(afterSuspendedRetry).toEqual({
        ...beforeAttempt,
        receipts: beforeAttempt.receipts + 1,
      });

      // Replay the suspension delivery and confirm unchanged revision and ledger state.
      expect(
        await control.apply({
          deliveryId: suspendDeliveryId,
          expectedRevision: beforeSuspend.revision,
          expectedBinding: beforeSuspend,
          observation: suspension,
        }),
      ).toEqual({
        status: 'replayed',
        revision: expectedSuspendedRevision,
        state: 'suspended',
      });
      expect(await control.read()).toMatchObject({
        revision: expectedSuspendedRevision,
        state: 'suspended',
      });
      expect(await readCounts(interrupted.runId)).toEqual(afterSuspendedRetry);

      // Resume the installation and verify fresh work produces one surviving receipt across replay.
      const suspendedState = await control.read();
      const resumeDeliveryId = randomUUID();
      const resumption = fixture.observation();
      const expectedResumedRevision = String(Number(suspendedState.revision) + 1);
      expect(
        await control.apply({
          deliveryId: resumeDeliveryId,
          expectedRevision: suspendedState.revision,
          expectedBinding: suspendedState,
          observation: resumption,
        }),
      ).toEqual({
        status: 'applied',
        revision: expectedResumedRevision,
        state: 'active',
      });

      const resumed = await admit(8);
      await fixture.admin.query(
        `INSERT INTO "${fixture.schema}".usage_reservations(id,tenant_id,account_id,review_run_id,idempotency_key,requested_units,requested_cost_micros)
         VALUES($1,$2,$3,$4,$5,1,0)`,
        [
          randomUUID(),
          fixture.tenantId,
          account.rows[0]!.id,
          resumed.runId,
          `resumed:${resumed.runId}`,
        ],
      );
      const beforeResumedExecution = await readCounts(interrupted.runId, resumed.runId);
      expect(beforeResumedExecution).toEqual({
        receipts: afterSuspendedRetry.receipts + 1,
        reservations: 2,
        events: 0,
        interruptedEvidence: 0,
        resumedEvidence: 0,
      });

      let resumedCalls = 0;
      const resumedResult = await freshExecution.run(
        requestFor(resumed.runId, 8),
        async (snapshot) => {
          resumedCalls += 1;
          return completed(snapshot);
        },
      );
      expect(resumedCalls).toBe(1);
      expect(resumedResult.outcome.status).toBe('completed');
      expect(resumedResult.replayed).toBe(false);

      let resumedReplayCalls = 0;
      const resumedReplay = await freshExecution.run(requestFor(resumed.runId, 8), async () => {
        resumedReplayCalls += 1;
        return completed({} as ReviewExecutionSnapshot);
      });
      expect(resumedReplayCalls).toBe(0);
      expect(resumedReplay.replayed).toBe(true);
      expect(resumedReplay.evidenceDigest).toBe(resumedResult.evidenceDigest);
      expect(resumedReplay.outcome).toEqual(resumedResult.outcome);

      // Replay the unsuspend delivery and confirm idempotent revision and ledger state.
      expect(
        await control.apply({
          deliveryId: resumeDeliveryId,
          expectedRevision: suspendedState.revision,
          expectedBinding: suspendedState,
          observation: resumption,
        }),
      ).toEqual({
        status: 'replayed',
        revision: expectedResumedRevision,
        state: 'active',
      });
      expect(await control.read()).toMatchObject({
        revision: expectedResumedRevision,
        state: 'active',
      });

      // For this non-developer tenant, reservation and usage_events counts stay unchanged
      // after execution and replay while exactly one execution receipt survives.
      expect(await readCounts(interrupted.runId, resumed.runId)).toEqual({
        ...beforeResumedExecution,
        resumedEvidence: 1,
      });
    } finally {
      await cleanup?.();
      cleanup = undefined;
    }
  }, 60_000);
});
