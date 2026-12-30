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

describe.skipIf(!enabled)('suspended installation execution gate', () => {
  it('blocks a funded capture while suspended and runs fresh work after resumption and replay', async () => {
    const fixture = await startInstallationLifecycleFixture();
    const control = fixture.store();
    const admission = openCommitSnapshotStore(fixture.tenantDatabase);
    const execution = openReviewExecutionStore(fixture.tenantDatabase);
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
          repositoryId: repositoryId,
          app: 'review',
          pullNumber,
          expectedHeadSha: head,
        },
        async () => ({
          snapshot: captureFor(pullNumber),
          pullRequest: {
            title: 'Suspension execution gate fixture',
            authorLogin: 'fixture-author',
            baseRef: 'main',
            headRef: `topic-${pullNumber}`,
            state: 'open',
          },
        }),
      );
    let repositoryId = '';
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
      repositoryId = repository.rows[0]!.id;

      // Preserve a Planner grant on the shared repository through Review suspension.
      const plannerId = randomUUID();
      await fixture.admin.query(
        `INSERT INTO "${fixture.schema}".installations(id,tenant_id,organization_id,github_installation_id,app_slug,app_namespace,github_app_id) VALUES($1,$2,$3,102,'planner','planner',202)`,
        [plannerId, fixture.tenantId, fixture.organizationId],
      );
      await fixture.admin.query(
        `INSERT INTO "${fixture.schema}".repository_installation_bindings(tenant_id,repository_id,installation_id,organization_id,app_namespace,github_app_id) VALUES($1,$2,$3,$4,'planner',202)`,
        [fixture.tenantId, repositoryId, plannerId, fixture.organizationId],
      );

      const blockedCapture = await admit(7);
      const activeCapture = await admit(8);
      const account = await fixture.admin.query<{ id: string }>(
        `INSERT INTO "${fixture.schema}".usage_ledger_accounts(tenant_id,review_unit_balance,safety_reserve_units) VALUES($1,10,0) RETURNING id`,
        [fixture.tenantId],
      );
      const blockedReservationId = randomUUID();
      await fixture.admin.query(
        `INSERT INTO "${fixture.schema}".usage_reservations(id,tenant_id,account_id,review_run_id,idempotency_key,requested_units,requested_cost_micros) VALUES($1,$2,$3,$4,$5,1,0)`,
        [
          blockedReservationId,
          fixture.tenantId,
          account.rows[0]!.id,
          blockedCapture.runId,
          `blocked:${blockedCapture.runId}`,
        ],
      );
      const reservationId = randomUUID();
      await fixture.admin.query(
        `INSERT INTO "${fixture.schema}".usage_reservations(id,tenant_id,account_id,review_run_id,idempotency_key,requested_units,requested_cost_micros) VALUES($1,$2,$3,$4,$5,1,0)`,
        [
          reservationId,
          fixture.tenantId,
          account.rows[0]!.id,
          activeCapture.runId,
          `control:${activeCapture.runId}`,
        ],
      );
      const activeResult = await execution.run(
        requestFor(activeCapture.runId, 8),
        async (snapshot) => completed(snapshot),
      );
      expect(activeResult.outcome.status).toBe('completed');
      expect(activeResult.replayed).toBe(false);

      const before = await fixture.admin.query<{ receipts: number; events: number }>(
        `SELECT (SELECT count(*)::int FROM "${fixture.schema}".installation_lifecycle_receipts) AS receipts,
                (SELECT count(*)::int FROM "${fixture.schema}".usage_events) AS events`,
      );
      const beforeState = await control.read();
      const deliveryId = randomUUID();
      const suspension = fixture.observation({
        state: 'suspended',
        suspendedAt: '2026-11-13T12:00:00.000Z',
        repositories: [],
      });
      expect(
        await control.apply({
          deliveryId,
          expectedRevision: beforeState.revision,
          expectedBinding: beforeState,
          observation: suspension,
        }),
      ).toMatchObject({ status: 'applied', state: 'suspended' });

      let callbackRan = false;
      await expect(
        execution.run(requestFor(blockedCapture.runId, 7), async () => {
          callbackRan = true;
          return completed({} as ReviewExecutionSnapshot);
        }),
      ).rejects.toMatchObject({ reason: 'unavailable' });
      expect(callbackRan).toBe(false);

      const afterAttempt = await fixture.admin.query<{
        receipts: number;
        events: number;
        executionReceipts: number;
      }>(
        `SELECT (SELECT count(*)::int FROM "${fixture.schema}".installation_lifecycle_receipts) AS receipts,
                (SELECT count(*)::int FROM "${fixture.schema}".usage_events) AS events,
                (SELECT count(*)::int FROM "${fixture.schema}".review_execution_evidence WHERE review_run_id=$1) AS "executionReceipts"`,
        [blockedCapture.runId],
      );
      expect(afterAttempt.rows[0]).toEqual({
        receipts: before.rows[0]!.receipts + 1,
        events: before.rows[0]!.events,
        executionReceipts: 0,
      });

      expect(
        await control.apply({
          deliveryId,
          expectedRevision: beforeState.revision,
          expectedBinding: beforeState,
          observation: suspension,
        }),
      ).toEqual({
        status: 'replayed',
        revision: String(Number(beforeState.revision) + 1),
        state: 'suspended',
      });
      expect(await control.read()).toMatchObject({ state: 'suspended' });
      const planner = await fixture.admin.query<{
        archived: boolean;
        reviewBinding: boolean;
        plannerBinding: boolean;
      }>(
        `SELECT r.archived,
                EXISTS(SELECT 1 FROM "${fixture.schema}".repository_installation_bindings b WHERE b.repository_id=r.id AND b.app_namespace='review') AS "reviewBinding",
                EXISTS(SELECT 1 FROM "${fixture.schema}".repository_installation_bindings b WHERE b.repository_id=r.id AND b.app_namespace='planner') AS "plannerBinding"
         FROM "${fixture.schema}".repositories r WHERE r.id=$1`,
        [repositoryId],
      );
      expect(planner.rows).toEqual([
        { archived: false, reviewBinding: false, plannerBinding: true },
      ]);
      const afterReplay = await fixture.admin.query<{ receipts: number; events: number }>(
        `SELECT (SELECT count(*)::int FROM "${fixture.schema}".installation_lifecycle_receipts) AS receipts,
                (SELECT count(*)::int FROM "${fixture.schema}".usage_events) AS events`,
      );
      expect(afterReplay.rows).toEqual(
        afterAttempt.rows.map(({ receipts, events }) => ({ receipts, events })),
      );

      // Resume the installation using an authoritative active observation at the current revision.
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
      expect(await control.read()).toMatchObject({
        revision: expectedResumedRevision,
        state: 'active',
      });
      const restored = await fixture.admin.query<{
        archived: boolean;
        reviewBinding: boolean;
        plannerBinding: boolean;
      }>(
        `SELECT r.archived,
                EXISTS(SELECT 1 FROM "${fixture.schema}".repository_installation_bindings b WHERE b.repository_id=r.id AND b.app_namespace='review') AS "reviewBinding",
                EXISTS(SELECT 1 FROM "${fixture.schema}".repository_installation_bindings b WHERE b.repository_id=r.id AND b.app_namespace='planner') AS "plannerBinding"
         FROM "${fixture.schema}".repositories r WHERE r.id=$1`,
        [repositoryId],
      );
      expect(restored.rows).toEqual([
        { archived: false, reviewBinding: true, plannerBinding: true },
      ]);

      // Admit, reserve, execute and replay fresh work after resumption.
      const resumedCapture = await admit(9);
      const resumedReservationId = randomUUID();
      await fixture.admin.query(
        `INSERT INTO "${fixture.schema}".usage_reservations(id,tenant_id,account_id,review_run_id,idempotency_key,requested_units,requested_cost_micros) VALUES($1,$2,$3,$4,$5,1,0)`,
        [
          resumedReservationId,
          fixture.tenantId,
          account.rows[0]!.id,
          resumedCapture.runId,
          `resumed:${resumedCapture.runId}`,
        ],
      );
      const resumedResult = await execution.run(
        requestFor(resumedCapture.runId, 9),
        async (snapshot) => completed(snapshot),
      );
      expect(resumedResult.outcome.status).toBe('completed');
      expect(resumedResult.replayed).toBe(false);

      let resumedReplayCallbackRan = false;
      const resumedReplay = await execution.run(requestFor(resumedCapture.runId, 9), async () => {
        resumedReplayCallbackRan = true;
        return completed({} as ReviewExecutionSnapshot);
      });
      expect(resumedReplayCallbackRan).toBe(false);
      expect(resumedReplay.replayed).toBe(true);
      expect(resumedReplay.evidenceDigest).toBe(resumedResult.evidenceDigest);
      expect(resumedReplay.outcome).toEqual(resumedResult.outcome);

      // Replay the unsuspend delivery and confirm idempotent lifecycle state.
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

      // Automatic usage_events posting in 0062_mock_ledger.sql applies only to the
      // fixed developer fixture tenant; this random fixture tenant verifies one
      // execution evidence row for the new run and zero rows for the blocked run.
      const afterRecovery = await fixture.admin.query<{
        receipts: number;
        events: number;
        blockedEvidence: number;
        resumedEvidence: number;
      }>(
        `SELECT (SELECT count(*)::int FROM "${fixture.schema}".installation_lifecycle_receipts) AS receipts,
                (SELECT count(*)::int FROM "${fixture.schema}".usage_events) AS events,
                (SELECT count(*)::int FROM "${fixture.schema}".review_execution_evidence WHERE review_run_id=$1) AS "blockedEvidence",
                (SELECT count(*)::int FROM "${fixture.schema}".review_execution_evidence WHERE review_run_id=$2) AS "resumedEvidence"`,
        [blockedCapture.runId, resumedCapture.runId],
      );
      expect(afterRecovery.rows[0]).toEqual({
        receipts: afterReplay.rows[0]!.receipts + 1,
        events: afterReplay.rows[0]!.events,
        blockedEvidence: 0,
        resumedEvidence: 1,
      });
    } finally {
      await fixture.close();
    }
  }, 60_000);
});
