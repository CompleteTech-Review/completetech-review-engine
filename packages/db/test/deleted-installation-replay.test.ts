import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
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

describe.skipIf(!enabled)('deleted installation replay and execution gate', () => {
  it('blocks old work and fresh admission after deletion and preserves receipts on replay', async () => {
    const fixture = await startInstallationLifecycleFixture();
    const control = fixture.store();
    const replayControl = fixture.store();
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
            title: 'Deleted installation replay fixture',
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

    try {
      const initial = await control.read();
      expect(initial).toMatchObject({ state: 'active', revision: '0' });

      const activeDeliveryId = randomUUID();
      const activeObservation = fixture.observation();
      const activeApply = {
        deliveryId: activeDeliveryId,
        expectedRevision: initial.revision,
        expectedBinding: initial,
        observation: activeObservation,
      };
      expect(await control.apply(activeApply)).toEqual({
        status: 'applied',
        revision: '1',
        state: 'active',
      });

      const repository = await fixture.admin.query<{ id: string }>(
        `SELECT id FROM "${fixture.schema}".repositories WHERE tenant_id=$1 AND github_repo_id=301`,
        [fixture.tenantId],
      );
      repositoryId = repository.rows[0]!.id;

      const earlierCapture = await admit(7);
      const account = await fixture.admin.query<{ id: string }>(
        `INSERT INTO "${fixture.schema}".usage_ledger_accounts(tenant_id,review_unit_balance,safety_reserve_units) VALUES($1,10,0) RETURNING id`,
        [fixture.tenantId],
      );
      await fixture.admin.query(
        `INSERT INTO "${fixture.schema}".usage_reservations(id,tenant_id,account_id,review_run_id,idempotency_key,requested_units,requested_cost_micros) VALUES($1,$2,$3,$4,$5,1,0)`,
        [
          randomUUID(),
          fixture.tenantId,
          account.rows[0]!.id,
          earlierCapture.runId,
          `deleted:${earlierCapture.runId}`,
        ],
      );

      const before = await fixture.admin.query<{
        receipts: number;
        events: number;
        evidence: number;
        runs: number;
      }>(
        `SELECT (SELECT count(*)::int FROM "${fixture.schema}".installation_lifecycle_receipts) AS receipts,
                (SELECT count(*)::int FROM "${fixture.schema}".usage_events) AS events,
                (SELECT count(*)::int FROM "${fixture.schema}".review_execution_evidence) AS evidence,
                (SELECT count(*)::int FROM "${fixture.schema}".review_runs) AS runs`,
      );

      const activeBinding = await control.read();
      const deletedDeliveryId = randomUUID();
      const deletedObservation = fixture.observation({
        state: 'deleted',
        suspendedAt: null,
        repositories: [],
      });
      const deletedApply = {
        deliveryId: deletedDeliveryId,
        expectedRevision: activeBinding.revision,
        expectedBinding: activeBinding,
        observation: deletedObservation,
      };
      expect(await control.apply(deletedApply)).toEqual({
        status: 'applied',
        revision: '2',
        state: 'deleted',
      });
      const deletedBinding = await control.read();
      expect(deletedBinding).toMatchObject({ revision: '2', state: 'deleted' });

      let callbackRan = false;
      await expect(
        execution.run(requestFor(earlierCapture.runId, 7), async () => {
          callbackRan = true;
          return completed({} as ReviewExecutionSnapshot);
        }),
      ).rejects.toMatchObject({ reason: 'unavailable' });
      expect(callbackRan).toBe(false);

      await expect(admit(8)).rejects.toMatchObject({
        name: 'SnapshotAdmissionError',
        reason: 'missing_binding',
      });

      const afterAttempts = await fixture.admin.query<{
        receipts: number;
        events: number;
        evidence: number;
        runs: number;
      }>(
        `SELECT (SELECT count(*)::int FROM "${fixture.schema}".installation_lifecycle_receipts) AS receipts,
                (SELECT count(*)::int FROM "${fixture.schema}".usage_events) AS events,
                (SELECT count(*)::int FROM "${fixture.schema}".review_execution_evidence) AS evidence,
                (SELECT count(*)::int FROM "${fixture.schema}".review_runs) AS runs`,
      );
      expect(afterAttempts.rows[0]).toEqual({
        receipts: before.rows[0]!.receipts + 1,
        events: before.rows[0]!.events,
        evidence: before.rows[0]!.evidence,
        runs: before.rows[0]!.runs,
      });

      // Replay deletion from an independent control store.
      expect(await replayControl.apply(deletedApply)).toEqual({
        status: 'replayed',
        revision: '2',
        state: 'deleted',
      });

      // Replay the earlier active receipt; the original revision is returned
      // and the current binding remains deleted.
      expect(await replayControl.apply(activeApply)).toEqual({
        status: 'replayed',
        revision: '1',
        state: 'active',
      });

      expect(await control.read()).toEqual(deletedBinding);
      expect(await replayControl.read()).toEqual(deletedBinding);

      const receipts = await fixture.admin.query<{
        delivery_id: string;
        revision: string;
        state: string;
      }>(
        `SELECT delivery_id,revision::text,state FROM "${fixture.schema}".installation_lifecycle_receipts ORDER BY revision`,
      );
      expect(receipts.rows).toEqual([
        { delivery_id: activeDeliveryId, revision: '1', state: 'active' },
        { delivery_id: deletedDeliveryId, revision: '2', state: 'deleted' },
      ]);

      const lifecycle = await fixture.admin.query<{ revision: string; state: string }>(
        `SELECT revision::text,state FROM "${fixture.schema}".installation_lifecycle_state WHERE installation_id=$1`,
        [fixture.installationId],
      );
      expect(lifecycle.rows).toEqual([{ revision: '2', state: 'deleted' }]);

      const afterReplay = await fixture.admin.query<{
        events: number;
        evidence: number;
        runs: number;
      }>(
        `SELECT (SELECT count(*)::int FROM "${fixture.schema}".usage_events) AS events,
                (SELECT count(*)::int FROM "${fixture.schema}".review_execution_evidence) AS evidence,
                (SELECT count(*)::int FROM "${fixture.schema}".review_runs) AS runs`,
      );
      expect(afterReplay.rows[0]).toEqual({
        events: before.rows[0]!.events,
        evidence: before.rows[0]!.evidence,
        runs: before.rows[0]!.runs,
      });
    } finally {
      await fixture.close();
    }
  }, 60_000);
});
