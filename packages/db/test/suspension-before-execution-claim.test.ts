import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { PoolClient } from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import { openCommitSnapshotStore } from '../src/commit-snapshot-store.js';
import { openReviewExecutionStore } from '../src/review-execution-store.js';
import { startInstallationLifecycleFixture } from './support/installation-lifecycle-fixture.js';

const enabled =
  process.env['DB_TESTS_REQUIRED'] === '1' || process.env['CTR_FIXTURE_TESTS'] === '1';
const head = 'a'.repeat(40);

describe.skipIf(!enabled)('suspension before execution claim', () => {
  let cleanup: (() => Promise<void>) | undefined;

  afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
  });

  it('blocks waiting and retrying executions, and suspension replay preserves an active binding revision', async () => {
    const fixture = await startInstallationLifecycleFixture();
    cleanup = fixture.close;
    const control = fixture.store();
    const admission = openCommitSnapshotStore(fixture.tenantDatabase);
    const execution = openReviewExecutionStore(fixture.tenantDatabase);
    const lockClient: PoolClient = await fixture.owner.connect();
    let lockHeld = false;
    let callbackRan = false;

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

      const capture = {
        schemaVersion: 1 as const,
        app: 'review' as const,
        installationId: 101,
        repositoryId: 301,
        owner: 'installation-org',
        repo: 'example',
        pullNumber: 7,
        headSha: head,
        baseSha: 'b'.repeat(40),
        mergeBaseSha: 'c'.repeat(40),
        files: [],
        diff: '',
      };
      const admitted = await admission.admit(
        {
          tenantId: fixture.tenantId,
          repositoryId,
          app: 'review',
          pullNumber: 7,
          expectedHeadSha: head,
        },
        async () => ({
          snapshot: {
            ...capture,
            contentHash: createHash('sha256').update(JSON.stringify(capture)).digest('hex'),
          },
          pullRequest: {
            title: 'Suspension before execution claim',
            authorLogin: 'fixture-author',
            baseRef: 'main',
            headRef: 'topic-7',
            state: 'open',
          },
        }),
      );
      const runId = admitted.runId;
      const request = {
        tenantId: fixture.tenantId,
        runId,
        expectedHeadSha: head,
        expectedRepository: 'installation-org/example',
        expectedPullRequestNumber: 7,
        configuration: {
          mode: 'mock' as const,
          model: 'ctr-mock/heuristic-v1' as const,
          configurationVersion: 'mock-v1' as const,
          timeoutMs: 1000,
        },
      };
      const account = await fixture.admin.query<{ id: string }>(
        `INSERT INTO "${fixture.schema}".usage_ledger_accounts(tenant_id,review_unit_balance,safety_reserve_units)
         VALUES($1,10,0) RETURNING id`,
        [fixture.tenantId],
      );
      await fixture.admin.query(
        `INSERT INTO "${fixture.schema}".usage_reservations(id,tenant_id,account_id,review_run_id,idempotency_key,requested_units,requested_cost_micros)
         VALUES($1,$2,$3,$4,$5,1,0)`,
        [randomUUID(), fixture.tenantId, account.rows[0]!.id, runId, `race:${runId}`],
      );

      await lockClient.query('BEGIN');
      lockHeld = true;
      await lockClient.query(
        'SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))',
        [`snapshot:${fixture.tenantId}:${repositoryId}:7`],
      );
      const waitingExecution = execution.run(request, async () => {
        callbackRan = true;
        throw new Error('execution callback must stay blocked');
      });

      let observedWait = false;
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const waiting = await fixture.admin.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM pg_catalog.pg_stat_activity
           WHERE usename='lifecycle_review_service' AND wait_event_type='Lock'
             AND query LIKE '%pg_advisory_xact_lock%'`,
        );
        if (waiting.rows[0]!.count > 0) {
          observedWait = true;
          break;
        }
        await delay(20);
      }
      expect(observedWait).toBe(true);

      const active = await control.read();
      const suspensionDeliveryId = randomUUID();
      const suspension = fixture.observation({
        state: 'suspended',
        suspendedAt: '2026-11-13T12:00:00.000Z',
        repositories: [],
      });
      const suspended = await control.apply({
        deliveryId: suspensionDeliveryId,
        expectedRevision: active.revision,
        expectedBinding: active,
        observation: suspension,
      });
      expect(suspended).toMatchObject({ status: 'applied', state: 'suspended' });

      await lockClient.query('COMMIT');
      lockHeld = false;
      await expect(waitingExecution).rejects.toMatchObject({
        name: 'TenantDatabaseError',
        reason: 'unavailable',
      });
      expect(callbackRan).toBe(false);

      let retryCallbackRan = false;
      await expect(
        execution.run(request, async () => {
          retryCallbackRan = true;
          throw new Error('retry callback must stay blocked');
        }),
      ).rejects.toMatchObject({ name: 'TenantDatabaseError', reason: 'unavailable' });
      expect(retryCallbackRan).toBe(false);

      const blockedEvidence = await fixture.admin.query<{ evidence: number }>(
        `SELECT count(*)::int AS evidence FROM "${fixture.schema}".review_execution_evidence WHERE review_run_id=$1`,
        [runId],
      );
      expect(blockedEvidence.rows[0]!.evidence).toBe(0);

      const suspendedBinding = await control.read();
      const resumed = await control.apply({
        deliveryId: randomUUID(),
        expectedRevision: suspendedBinding.revision,
        expectedBinding: suspendedBinding,
        observation: fixture.observation(),
      });
      expect(resumed).toMatchObject({ status: 'applied', state: 'active' });
      const activeAfterResume = await control.read();
      const replay = await control.apply({
        deliveryId: suspensionDeliveryId,
        expectedRevision: active.revision,
        expectedBinding: active,
        observation: suspension,
      });
      expect(replay).toEqual({
        status: 'replayed',
        revision: suspended.revision,
        state: 'suspended',
      });
      expect(await control.read()).toEqual(activeAfterResume);
      const binding = await fixture.admin.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM "${fixture.schema}".repository_installation_bindings
         WHERE tenant_id=$1 AND repository_id=(SELECT id FROM "${fixture.schema}".repositories WHERE github_repo_id=301)
           AND installation_id=$2`,
        [fixture.tenantId, fixture.installationId],
      );
      expect(binding.rows[0]!.count).toBe(1);
    } finally {
      if (lockHeld) {
        await lockClient.query('ROLLBACK');
      }
      lockClient.release();
      await cleanup?.();
      cleanup = undefined;
    }
  }, 60_000);
});
