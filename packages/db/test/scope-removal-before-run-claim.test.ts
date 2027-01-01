import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { PoolClient } from 'pg';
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

describe.skipIf(!enabled)('repository scope removal before execution claim', () => {
  let cleanup: (() => Promise<void>) | undefined;

  afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
  });

  it('blocks a waiting removed-repository run and its retry while allowing a funded retained sibling to execute', async () => {
    const fixture = await startInstallationLifecycleFixture();
    cleanup = fixture.close;
    const control = fixture.store();
    const admission = openCommitSnapshotStore(fixture.tenantDatabase);
    const execution = openReviewExecutionStore(fixture.tenantDatabase);
    const captureFor = (githubRepositoryId: string, owner: string, repo: string) => {
      const capture = {
        schemaVersion: 1 as const,
        app: 'review' as const,
        installationId: 101,
        repositoryId: Number(githubRepositoryId),
        owner,
        repo,
        pullNumber: 7,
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
    const admit = (repositoryId: string, githubId: string, fullName: string) => {
      const [owner, repo] = fullName.split('/');
      return admission.admit(
        {
          tenantId: fixture.tenantId,
          repositoryId,
          app: 'review',
          pullNumber: 7,
          expectedHeadSha: head,
        },
        async () => ({
          snapshot: captureFor(githubId, owner!, repo!),
          pullRequest: {
            title: 'Scope removal before execution claim',
            authorLogin: 'fixture-author',
            baseRef: 'main',
            headRef: 'topic-7',
            state: 'open',
          },
        }),
      );
    };
    const requestFor = (runId: string, repository: string) => ({
      tenantId: fixture.tenantId,
      runId,
      expectedHeadSha: head,
      expectedRepository: repository,
      expectedPullRequestNumber: 7,
      configuration: {
        mode: 'mock' as const,
        model: 'ctr-mock/heuristic-v1' as const,
        configurationVersion: 'mock-v1' as const,
        timeoutMs: 1000,
      },
    });

    const removedRepo = {
      id: '301',
      ownerId: '42',
      fullName: 'installation-org/example',
      defaultBranch: 'main',
      archived: false,
    };
    const retainedRepo = {
      id: '302',
      ownerId: '42',
      fullName: 'installation-org/retained',
      defaultBranch: 'main',
      archived: false,
    };

    let lockClient: PoolClient | undefined;
    let lockHeld = false;
    let callbackRan = false;

    try {
      const initial = await control.read();
      expect(
        await control.apply({
          deliveryId: randomUUID(),
          expectedRevision: initial.revision,
          expectedBinding: initial,
          observation: fixture.observation({
            repositories: [removedRepo, retainedRepo],
          }),
        }),
      ).toMatchObject({ status: 'applied', revision: '1', state: 'active' });

      const repositories = await fixture.admin.query<{
        id: string;
        github_repo_id: string;
        full_name: string;
      }>(
        `SELECT id,github_repo_id::text,full_name FROM "${fixture.schema}".repositories WHERE tenant_id=$1 ORDER BY github_repo_id`,
        [fixture.tenantId],
      );
      expect(repositories.rows).toEqual([
        expect.objectContaining({ github_repo_id: '301', full_name: 'installation-org/example' }),
        expect.objectContaining({ github_repo_id: '302', full_name: 'installation-org/retained' }),
      ]);
      const removed = repositories.rows[0]!;
      const retained = repositories.rows[1]!;

      const removedAdmitted = await admit(removed.id, removed.github_repo_id, removed.full_name);
      const retainedAdmitted = await admit(
        retained.id,
        retained.github_repo_id,
        retained.full_name,
      );

      const account = await fixture.admin.query<{ id: string }>(
        `INSERT INTO "${fixture.schema}".usage_ledger_accounts(tenant_id,review_unit_balance,safety_reserve_units)
         VALUES($1,10,0) RETURNING id`,
        [fixture.tenantId],
      );
      await fixture.admin.query(
        `INSERT INTO "${fixture.schema}".usage_reservations(id,tenant_id,account_id,review_run_id,idempotency_key,requested_units,requested_cost_micros)
         VALUES($1,$2,$3,$4,$5,1,0),($6,$2,$3,$7,$8,1,0)`,
        [
          randomUUID(),
          fixture.tenantId,
          account.rows[0]!.id,
          removedAdmitted.runId,
          `race:${removedAdmitted.runId}`,
          randomUUID(),
          retainedAdmitted.runId,
          `retained:${retainedAdmitted.runId}`,
        ],
      );

      const beforeCounts = await fixture.admin.query<{ receipts: number; events: number }>(
        `SELECT (SELECT count(*)::int FROM "${fixture.schema}".installation_lifecycle_receipts) AS receipts,
                (SELECT count(*)::int FROM "${fixture.schema}".usage_events) AS events`,
      );

      lockClient = await fixture.owner.connect();
      await lockClient.query('BEGIN');
      lockHeld = true;
      await lockClient.query(
        'SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))',
        [`snapshot:${fixture.tenantId}:${removed.id}:7`],
      );

      const removedRequest = requestFor(removedAdmitted.runId, removed.full_name);
      const waitingExecution = execution.run(removedRequest, async () => {
        callbackRan = true;
        throw new Error('removed repository execution callback must stay blocked');
      });
      void waitingExecution.catch(() => {});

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

      const beforeRemoval = await control.read();
      const removalDeliveryId = randomUUID();
      const narrowedObservation = fixture.observation({
        repositories: [retainedRepo],
      });
      const removedScope = await control.apply({
        deliveryId: removalDeliveryId,
        expectedRevision: beforeRemoval.revision,
        expectedBinding: beforeRemoval,
        observation: narrowedObservation,
      });
      expect(removedScope).toEqual({
        status: 'applied',
        revision: '2',
        state: 'active',
      });
      const afterRemoval = await control.read();
      expect(afterRemoval).toMatchObject({
        revision: '2',
        state: 'active',
      });

      await lockClient.query('COMMIT');
      lockHeld = false;

      await expect(waitingExecution).rejects.toMatchObject({
        name: 'TenantDatabaseError',
        reason: 'unavailable',
      });
      expect(callbackRan).toBe(false);

      let retryCallbackRan = false;
      await expect(
        execution.run(removedRequest, async () => {
          retryCallbackRan = true;
          throw new Error('removed repository retry callback must stay blocked');
        }),
      ).rejects.toMatchObject({
        name: 'TenantDatabaseError',
        reason: 'unavailable',
      });
      expect(retryCallbackRan).toBe(false);

      const afterBlocked = await fixture.admin.query<{
        receipts: number;
        events: number;
        removedEvidence: number;
        removedStatus: string;
      }>(
        `SELECT (SELECT count(*)::int FROM "${fixture.schema}".installation_lifecycle_receipts) AS receipts,
                (SELECT count(*)::int FROM "${fixture.schema}".usage_events) AS events,
                (SELECT count(*)::int FROM "${fixture.schema}".review_execution_evidence WHERE review_run_id=$1) AS "removedEvidence",
                (SELECT status FROM "${fixture.schema}".review_runs WHERE id=$1) AS "removedStatus"`,
        [removedAdmitted.runId],
      );
      expect(afterBlocked.rows[0]).toEqual({
        receipts: beforeCounts.rows[0]!.receipts + 1,
        events: beforeCounts.rows[0]!.events,
        removedEvidence: 0,
        removedStatus: 'admitted',
      });

      const retainedExecution = await execution.run(
        requestFor(retainedAdmitted.runId, retained.full_name),
        async (snapshot) => completed(snapshot),
      );
      expect(retainedExecution.outcome.status).toBe('completed');
      expect(retainedExecution.replayed).toBe(false);

      const bindings = await fixture.admin.query<{ github_repo_id: string }>(
        `SELECT r.github_repo_id::text
         FROM "${fixture.schema}".repository_installation_bindings b
         JOIN "${fixture.schema}".repositories r
           ON r.id=b.repository_id AND r.tenant_id=b.tenant_id
         WHERE b.tenant_id=$1 AND b.installation_id=$2
         ORDER BY r.github_repo_id`,
        [fixture.tenantId, fixture.installationId],
      );
      expect(bindings.rows).toEqual([{ github_repo_id: '302' }]);

      const replayed = await control.apply({
        deliveryId: removalDeliveryId,
        expectedRevision: beforeRemoval.revision,
        expectedBinding: beforeRemoval,
        observation: narrowedObservation,
      });
      expect(replayed).toEqual({
        status: 'replayed',
        revision: '2',
        state: 'active',
      });
      expect(await control.read()).toEqual(afterRemoval);

      const durable = await fixture.admin.query<{
        receipts: number;
        events: number;
        removedEvidence: number;
        retainedEvidence: number;
        receiptRevision: string;
        receiptState: string;
      }>(
        `SELECT (SELECT count(*)::int FROM "${fixture.schema}".installation_lifecycle_receipts) AS receipts,
                (SELECT count(*)::int FROM "${fixture.schema}".usage_events) AS events,
                (SELECT count(*)::int FROM "${fixture.schema}".review_execution_evidence WHERE review_run_id=$1) AS "removedEvidence",
                (SELECT count(*)::int FROM "${fixture.schema}".review_execution_evidence WHERE review_run_id=$2) AS "retainedEvidence",
                (SELECT revision::text FROM "${fixture.schema}".installation_lifecycle_receipts
                  WHERE tenant_id=$3 AND installation_id=$4 AND delivery_id=$5) AS "receiptRevision",
                (SELECT state FROM "${fixture.schema}".installation_lifecycle_receipts
                  WHERE tenant_id=$3 AND installation_id=$4 AND delivery_id=$5) AS "receiptState"`,
        [
          removedAdmitted.runId,
          retainedAdmitted.runId,
          fixture.tenantId,
          fixture.installationId,
          removalDeliveryId,
        ],
      );
      expect(durable.rows[0]).toEqual({
        receipts: beforeCounts.rows[0]!.receipts + 1,
        events: beforeCounts.rows[0]!.events,
        removedEvidence: 0,
        retainedEvidence: 1,
        receiptRevision: '2',
        receiptState: 'active',
      });
    } finally {
      if (lockHeld && lockClient) {
        await lockClient.query('ROLLBACK').catch(() => {});
      }
      lockClient?.release();
      await cleanup?.();
      cleanup = undefined;
    }
  }, 60_000);
});
