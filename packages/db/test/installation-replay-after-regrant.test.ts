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

const retainedRepo = {
  id: '301',
  ownerId: '42',
  fullName: 'installation-org/example',
  defaultBranch: 'main',
  archived: false,
} as const;

const regrantedRepo = {
  id: '302',
  ownerId: '42',
  fullName: 'installation-org/regranted',
  defaultBranch: 'main',
  archived: false,
} as const;

const bothRepos = [retainedRepo, regrantedRepo] as const;
const retainedOnly = [retainedRepo] as const;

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

function captureFor(repo: typeof retainedRepo | typeof regrantedRepo, pullNumber: number) {
  const [owner, repoName] = repo.fullName.split('/') as [string, string];
  const capture = {
    schemaVersion: 1 as const,
    app: 'review' as const,
    installationId: 101,
    repositoryId: Number(repo.id),
    owner,
    repo: repoName,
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
}

describe.skipIf(!enabled)('installation replay after repository regrant', () => {
  it('keeps replayed removal and suspension receipts historical after restoring the same repository', async () => {
    const fixture = await startInstallationLifecycleFixture();
    try {
      const control = fixture.store();
      const admission = openCommitSnapshotStore(fixture.tenantDatabase);
      const execution = openReviewExecutionStore(fixture.tenantDatabase);

      const admit = (
        repositoryId: string,
        repo: typeof retainedRepo | typeof regrantedRepo,
        pullNumber: number,
      ) =>
        admission.admit(
          {
            tenantId: fixture.tenantId,
            repositoryId,
            app: 'review',
            pullNumber,
            expectedHeadSha: head,
          },
          async () => ({
            snapshot: captureFor(repo, pullNumber),
            pullRequest: {
              title: 'Installation replay after regrant fixture',
              authorLogin: 'fixture-author',
              baseRef: 'main',
              headRef: `topic-${pullNumber}`,
              state: 'open',
            },
          }),
        );

      const requestFor = (
        runId: string,
        repo: typeof retainedRepo | typeof regrantedRepo,
        pullNumber: number,
      ) => ({
        tenantId: fixture.tenantId,
        runId,
        expectedHeadSha: head,
        expectedRepository: repo.fullName,
        expectedPullRequestNumber: pullNumber,
        configuration: {
          mode: 'mock' as const,
          model: 'ctr-mock/heuristic-v1' as const,
          configurationVersion: 'mock-v1' as const,
          timeoutMs: 1000,
        },
      });

      const readRepositories = () =>
        fixture.admin.query<{
          id: string;
          github_repo_id: string;
          full_name: string;
          archived: boolean;
          review_binding: boolean;
        }>(
          `SELECT r.id,
                  r.github_repo_id::text,
                  r.full_name,
                  r.archived,
                  EXISTS(SELECT 1 FROM "${fixture.schema}".repository_installation_bindings b
                         WHERE b.tenant_id=r.tenant_id AND b.repository_id=r.id AND b.app_namespace='review') AS review_binding
           FROM "${fixture.schema}".repositories r
           WHERE r.tenant_id=$1
           ORDER BY r.github_repo_id`,
          [fixture.tenantId],
        );

      const readReceipts = () =>
        fixture.admin.query<{
          delivery_id: string;
          expected_revision: string;
          revision: string;
          state: string;
        }>(
          `SELECT delivery_id, expected_revision::text, revision::text, state
           FROM "${fixture.schema}".installation_lifecycle_receipts
           WHERE tenant_id=$1 AND installation_id=$2
           ORDER BY revision`,
          [fixture.tenantId, fixture.installationId],
        );

      // 1. Activate the already-bound Review installation with both repositories.
      const initialBinding = await control.read();
      expect(initialBinding).toMatchObject({
        app: 'review',
        githubAppId: '201',
        githubInstallationId: '101',
        revision: '0',
        state: 'active',
      });
      const initialDeliveryId = randomUUID();
      expect(
        await control.apply({
          deliveryId: initialDeliveryId,
          expectedRevision: initialBinding.revision,
          expectedBinding: initialBinding,
          observation: fixture.observation({ repositories: [...bothRepos] }),
        }),
      ).toEqual({ status: 'applied', revision: '1', state: 'active' });

      const initialRepos = await readRepositories();
      const repoIds = new Map(initialRepos.rows.map((row) => [row.github_repo_id, row.id]));
      const retainedRepositoryId = repoIds.get(retainedRepo.id)!;
      const regrantedRepositoryId = repoIds.get(regrantedRepo.id)!;
      expect(retainedRepositoryId).toBeTruthy();
      expect(regrantedRepositoryId).toBeTruthy();

      const account = await fixture.admin.query<{ id: string }>(
        `INSERT INTO "${fixture.schema}".usage_ledger_accounts(tenant_id,review_unit_balance,safety_reserve_units) VALUES($1,10,0) RETURNING id`,
        [fixture.tenantId],
      );
      const fundRun = (runId: string, keyPrefix: string) =>
        fixture.admin.query(
          `INSERT INTO "${fixture.schema}".usage_reservations(id,tenant_id,account_id,review_run_id,idempotency_key,requested_units,requested_cost_micros) VALUES($1,$2,$3,$4,$5,1,0)`,
          [randomUUID(), fixture.tenantId, account.rows[0]!.id, runId, `${keyPrefix}:${runId}`],
        );

      // Admit and fund one capture on each repository before the gap.
      const gapCapture = await admit(regrantedRepositoryId, regrantedRepo, 11);
      await fundRun(gapCapture.runId, 'gap');
      const controlCapture = await admit(retainedRepositoryId, retainedRepo, 12);
      await fundRun(controlCapture.runId, 'control');

      // 2. Remove repository 302 while retaining repository 301 as a control.
      const beforeRemoval = await control.read();
      const removal = {
        deliveryId: randomUUID(),
        expectedRevision: beforeRemoval.revision,
        expectedBinding: beforeRemoval,
        observation: fixture.observation({ repositories: [...retainedOnly] }),
      };
      expect(await control.apply(removal)).toEqual({
        status: 'applied',
        revision: '2',
        state: 'active',
      });

      expect((await readRepositories()).rows).toEqual([
        {
          id: retainedRepositoryId,
          github_repo_id: retainedRepo.id,
          full_name: retainedRepo.fullName,
          archived: false,
          review_binding: true,
        },
        {
          id: regrantedRepositoryId,
          github_repo_id: regrantedRepo.id,
          full_name: regrantedRepo.fullName,
          archived: false,
          review_binding: false,
        },
      ]);

      // During the removal gap, repository 302 refuses both execution and new admission.
      let removedGapCallbackRan = false;
      await expect(
        execution.run(requestFor(gapCapture.runId, regrantedRepo, 11), async () => {
          removedGapCallbackRan = true;
          return completed({} as ReviewExecutionSnapshot);
        }),
      ).rejects.toMatchObject({ name: 'ReviewExecutionStoreError', reason: 'unavailable' });
      expect(removedGapCallbackRan).toBe(false);
      await expect(admit(regrantedRepositoryId, regrantedRepo, 13)).rejects.toMatchObject({
        name: 'SnapshotAdmissionError',
        reason: 'missing_binding',
      });

      // 3. Suspend the installation.
      const beforeSuspend = await control.read();
      const suspension = {
        deliveryId: randomUUID(),
        expectedRevision: beforeSuspend.revision,
        expectedBinding: beforeSuspend,
        observation: fixture.observation({
          state: 'suspended',
          suspendedAt: '2026-11-14T12:00:00.000Z',
          repositories: [],
        }),
      };
      expect(await control.apply(suspension)).toEqual({
        status: 'applied',
        revision: '3',
        state: 'suspended',
      });

      // During suspension, both the removed repository and the control repository refuse execution.
      let suspendedGapCallbackRan = false;
      await expect(
        execution.run(requestFor(gapCapture.runId, regrantedRepo, 11), async () => {
          suspendedGapCallbackRan = true;
          return completed({} as ReviewExecutionSnapshot);
        }),
      ).rejects.toMatchObject({ name: 'ReviewExecutionStoreError', reason: 'unavailable' });
      expect(suspendedGapCallbackRan).toBe(false);

      let suspendedControlCallbackRan = false;
      await expect(
        execution.run(requestFor(controlCapture.runId, retainedRepo, 12), async () => {
          suspendedControlCallbackRan = true;
          return completed({} as ReviewExecutionSnapshot);
        }),
      ).rejects.toMatchObject({ name: 'ReviewExecutionStoreError', reason: 'unavailable' });
      expect(suspendedControlCallbackRan).toBe(false);
      await expect(admit(retainedRepositoryId, retainedRepo, 14)).rejects.toMatchObject({
        name: 'SnapshotAdmissionError',
        reason: 'missing_binding',
      });

      // 4. Resume the installation with only the retained repository.
      const beforeResume = await control.read();
      const resumption = {
        deliveryId: randomUUID(),
        expectedRevision: beforeResume.revision,
        expectedBinding: beforeResume,
        observation: fixture.observation({ repositories: [...retainedOnly] }),
      };
      expect(await control.apply(resumption)).toEqual({
        status: 'applied',
        revision: '4',
        state: 'active',
      });

      // 5. Regrant the same numeric repository (302) under the same full name.
      const beforeRegrant = await control.read();
      const regrant = {
        deliveryId: randomUUID(),
        expectedRevision: beforeRegrant.revision,
        expectedBinding: beforeRegrant,
        observation: fixture.observation({ repositories: [...bothRepos] }),
      };
      expect(await control.apply(regrant)).toEqual({
        status: 'applied',
        revision: '5',
        state: 'active',
      });

      const expectedReceipts = [
        {
          delivery_id: initialDeliveryId,
          expected_revision: '0',
          revision: '1',
          state: 'active',
        },
        {
          delivery_id: removal.deliveryId,
          expected_revision: '1',
          revision: '2',
          state: 'active',
        },
        {
          delivery_id: suspension.deliveryId,
          expected_revision: '2',
          revision: '3',
          state: 'suspended',
        },
        {
          delivery_id: resumption.deliveryId,
          expected_revision: '3',
          revision: '4',
          state: 'active',
        },
        {
          delivery_id: regrant.deliveryId,
          expected_revision: '4',
          revision: '5',
          state: 'active',
        },
      ];
      expect((await readReceipts()).rows).toEqual(expectedReceipts);

      const expectedRepos = [
        {
          id: retainedRepositoryId,
          github_repo_id: retainedRepo.id,
          full_name: retainedRepo.fullName,
          archived: false,
          review_binding: true,
        },
        {
          id: regrantedRepositoryId,
          github_repo_id: regrantedRepo.id,
          full_name: regrantedRepo.fullName,
          archived: false,
          review_binding: true,
        },
      ];
      expect((await readRepositories()).rows).toEqual(expectedRepos);

      // 6. Redeliver the original removal and suspension through fresh database handles.
      const replayRemovalControl = fixture.store();
      expect(await replayRemovalControl.apply(removal)).toEqual({
        status: 'replayed',
        revision: '2',
        state: 'active',
      });
      expect(await replayRemovalControl.read()).toMatchObject({
        revision: '5',
        state: 'active',
      });

      const replaySuspensionControl = fixture.store();
      expect(await replaySuspensionControl.apply(suspension)).toEqual({
        status: 'replayed',
        revision: '3',
        state: 'suspended',
      });
      expect(await replaySuspensionControl.read()).toMatchObject({
        revision: '5',
        state: 'active',
      });

      // Confirm receipts, lifecycle revision, and current repository membership stay intact.
      const lifecycleState = await fixture.admin.query<{ revision: string; state: string }>(
        `SELECT revision::text, state FROM "${fixture.schema}".installation_lifecycle_state WHERE tenant_id=$1 AND installation_id=$2`,
        [fixture.tenantId, fixture.installationId],
      );
      expect(lifecycleState.rows).toEqual([{ revision: '5', state: 'active' }]);
      expect((await readReceipts()).rows).toEqual(expectedReceipts);
      expect((await readRepositories()).rows).toEqual(expectedRepos);

      // 7. Confirm eligibility for a fresh capture after restoration and late replays.
      const restoredCapture = await admit(regrantedRepositoryId, regrantedRepo, 21);
      await fundRun(restoredCapture.runId, 'restored');
      const freshExecution = openReviewExecutionStore(fixture.tenantDatabase);
      const restoredResult = await freshExecution.run(
        requestFor(restoredCapture.runId, regrantedRepo, 21),
        async (snapshot) => completed(snapshot),
      );
      expect(restoredResult.outcome.status).toBe('completed');
      expect(restoredResult.replayed).toBe(false);

      let restoredReplayCallbackRan = false;
      const restoredReplay = await freshExecution.run(
        requestFor(restoredCapture.runId, regrantedRepo, 21),
        async () => {
          restoredReplayCallbackRan = true;
          return completed({} as ReviewExecutionSnapshot);
        },
      );
      expect(restoredReplayCallbackRan).toBe(false);
      expect(restoredReplay.replayed).toBe(true);
      expect(restoredReplay.evidenceDigest).toBe(restoredResult.evidenceDigest);
      expect(restoredReplay.outcome).toEqual(restoredResult.outcome);

      // The retained control repository also executes normally after restoration and replays.
      const controlResult = await freshExecution.run(
        requestFor(controlCapture.runId, retainedRepo, 12),
        async (snapshot) => completed(snapshot),
      );
      expect(controlResult.outcome.status).toBe('completed');
      expect(controlResult.replayed).toBe(false);

      const afterExecution = await fixture.admin.query<{
        receipts: number;
        gap_evidence: number;
        restored_evidence: number;
        control_evidence: number;
      }>(
        `SELECT (SELECT count(*)::int FROM "${fixture.schema}".installation_lifecycle_receipts WHERE tenant_id=$1 AND installation_id=$2) AS receipts,
                (SELECT count(*)::int FROM "${fixture.schema}".review_execution_evidence WHERE review_run_id=$3) AS gap_evidence,
                (SELECT count(*)::int FROM "${fixture.schema}".review_execution_evidence WHERE review_run_id=$4) AS restored_evidence,
                (SELECT count(*)::int FROM "${fixture.schema}".review_execution_evidence WHERE review_run_id=$5) AS control_evidence`,
        [
          fixture.tenantId,
          fixture.installationId,
          gapCapture.runId,
          restoredCapture.runId,
          controlCapture.runId,
        ],
      );
      expect(afterExecution.rows[0]).toEqual({
        receipts: 5,
        gap_evidence: 0,
        restored_evidence: 1,
        control_evidence: 1,
      });
    } finally {
      await fixture.close();
    }
  }, 60_000);
});
