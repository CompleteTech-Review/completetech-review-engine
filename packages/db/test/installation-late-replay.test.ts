import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openCommitSnapshotStore } from '../src/commit-snapshot-store.js';
import {
  openInstallationControlDatabase,
  type InstallationControlDatabase,
  type LifecycleControlObservation,
} from '../src/installation-lifecycle.js';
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

const removedRepo = {
  id: '302',
  ownerId: '42',
  fullName: 'installation-org/removed',
  defaultBranch: 'main',
  archived: false,
} as const;

const bothRepos = [retainedRepo, removedRepo] as const;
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

function captureFor(repo: typeof retainedRepo | typeof removedRepo, pullNumber: number) {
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

async function runLateReplayScenario(withPlanner: boolean) {
  const fixture = await startInstallationLifecycleFixture();
  let plannerControl: InstallationControlDatabase | undefined;
  try {
    const reviewControl = fixture.store();
    const admission = openCommitSnapshotStore(fixture.tenantDatabase);
    const execution = openReviewExecutionStore(fixture.tenantDatabase);

    const admit = (
      repositoryId: string,
      repo: typeof retainedRepo | typeof removedRepo,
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
            title: 'Installation late replay fixture',
            authorLogin: 'fixture-author',
            baseRef: 'main',
            headRef: `topic-${pullNumber}`,
            state: 'open',
          },
        }),
      );

    const requestFor = (
      runId: string,
      repo: typeof retainedRepo | typeof removedRepo,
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

    // Activate the already-bound Review installation with two repositories.
    const initialBinding = await reviewControl.read();
    expect(initialBinding).toMatchObject({
      app: 'review',
      githubAppId: '201',
      githubInstallationId: '101',
      revision: '0',
      state: 'active',
    });
    const initialDeliveryId = randomUUID();
    expect(
      await reviewControl.apply({
        deliveryId: initialDeliveryId,
        expectedRevision: initialBinding.revision,
        expectedBinding: initialBinding,
        observation: fixture.observation({ repositories: [...bothRepos] }),
      }),
    ).toEqual({ status: 'applied', revision: '1', state: 'active' });

    const repoRows = await fixture.admin.query<{ id: string; github_repo_id: string }>(
      `SELECT id, github_repo_id::text FROM "${fixture.schema}".repositories WHERE tenant_id=$1 ORDER BY github_repo_id`,
      [fixture.tenantId],
    );
    const repoIds = new Map(repoRows.rows.map((row) => [row.github_repo_id, row.id]));
    const retainedRepositoryId = repoIds.get(retainedRepo.id)!;
    const removedRepositoryId = repoIds.get(removedRepo.id)!;
    expect(retainedRepositoryId).toBeTruthy();
    expect(removedRepositoryId).toBeTruthy();

    // Provision an independent Planner installation binding with its own restricted
    // control role when checking for accidental cross-app mutations.
    const plannerInstallationId = randomUUID();
    const plannerActivationDeliveryId = randomUUID();
    let plannerBefore: Awaited<ReturnType<InstallationControlDatabase['read']>> | undefined;
    if (withPlanner) {
      const plannerRole = 'planner_control';
      const plannerPassword = randomUUID();
      await fixture.admin.query(
        `INSERT INTO "${fixture.schema}".installations(id,tenant_id,organization_id,github_installation_id,app_slug,app_namespace,github_app_id) VALUES($1,$2,$3,102,'planner','planner',202)`,
        [plannerInstallationId, fixture.tenantId, fixture.organizationId],
      );
      await fixture.admin.query(`CREATE ROLE ${plannerRole} LOGIN PASSWORD '${plannerPassword}'`);
      await fixture.admin.query(`GRANT USAGE ON SCHEMA "${fixture.schema}" TO ${plannerRole}`);
      await fixture.admin.query(
        `GRANT EXECUTE ON FUNCTION "${fixture.schema}".installation_lifecycle_read(text),"${fixture.schema}".installation_lifecycle_apply(text,uuid,bigint,jsonb,jsonb) TO ${plannerRole}`,
      );
      await fixture.owner.query(
        `INSERT INTO "${fixture.schema}".installation_control_grants(role_oid,role_name,routing_tenant,organization_id,installation_id,app_namespace,github_app_id) SELECT oid,rolname,$1,$2,$3,'planner',202 FROM pg_roles WHERE rolname=$4`,
        [fixture.tenantId, fixture.organizationId, plannerInstallationId, plannerRole],
      );
      const plannerUrl = new URL('postgresql://localhost/postgres');
      plannerUrl.username = plannerRole;
      plannerUrl.password = plannerPassword;
      plannerUrl.searchParams.set('host', String(fixture.owner.options.host));
      plannerUrl.searchParams.set('port', String(fixture.owner.options.port));
      plannerUrl.searchParams.set('options', '-c search_path=public');
      plannerControl = openInstallationControlDatabase({
        connectionString: plannerUrl.toString(),
        schema: fixture.schema,
      });
      const plannerInitial = await plannerControl.read();
      expect(plannerInitial).toMatchObject({
        app: 'planner',
        githubAppId: '202',
        githubInstallationId: '102',
        revision: '0',
        state: 'active',
      });
      const plannerObservation: LifecycleControlObservation = {
        state: 'active',
        installationId: '102',
        appId: '202',
        accountId: '42',
        suspendedAt: null,
        repositories: [...bothRepos],
      };
      expect(
        await plannerControl.apply({
          deliveryId: plannerActivationDeliveryId,
          expectedRevision: plannerInitial.revision,
          expectedBinding: plannerInitial,
          observation: plannerObservation,
        }),
      ).toEqual({ status: 'applied', revision: '1', state: 'active' });
      plannerBefore = await plannerControl.read();
    }

    // Admit and reserve work on the repository that will later be removed.
    const account = await fixture.admin.query<{ id: string }>(
      `INSERT INTO "${fixture.schema}".usage_ledger_accounts(tenant_id,review_unit_balance,safety_reserve_units) VALUES($1,10,0) RETURNING id`,
      [fixture.tenantId],
    );
    const removedCapture = await admit(removedRepositoryId, removedRepo, 11);
    await fixture.admin.query(
      `INSERT INTO "${fixture.schema}".usage_reservations(id,tenant_id,account_id,review_run_id,idempotency_key,requested_units,requested_cost_micros) VALUES($1,$2,$3,$4,$5,1,0)`,
      [
        randomUUID(),
        fixture.tenantId,
        account.rows[0]!.id,
        removedCapture.runId,
        `removed:${removedCapture.runId}`,
      ],
    );

    // 1. Suspend the Review installation.
    const beforeSuspend = await reviewControl.read();
    const suspension = {
      deliveryId: randomUUID(),
      expectedRevision: beforeSuspend.revision,
      expectedBinding: beforeSuspend,
      observation: fixture.observation({
        state: 'suspended',
        suspendedAt: '2026-11-13T12:00:00.000Z',
        repositories: [],
      }),
    };
    expect(await reviewControl.apply(suspension)).toEqual({
      status: 'applied',
      revision: '2',
      state: 'suspended',
    });

    // 2. Resume the Review installation with both repositories.
    const beforeResume = await reviewControl.read();
    const resumption = {
      deliveryId: randomUUID(),
      expectedRevision: beforeResume.revision,
      expectedBinding: beforeResume,
      observation: fixture.observation({ repositories: [...bothRepos] }),
    };
    expect(await reviewControl.apply(resumption)).toEqual({
      status: 'applied',
      revision: '3',
      state: 'active',
    });

    // 3. Remove one repository, retaining only the primary repository.
    const beforeRemoval = await reviewControl.read();
    const removal = {
      deliveryId: randomUUID(),
      expectedRevision: beforeRemoval.revision,
      expectedBinding: beforeRemoval,
      observation: fixture.observation({ repositories: [...retainedOnly] }),
    };
    expect(await reviewControl.apply(removal)).toEqual({
      status: 'applied',
      revision: '4',
      state: 'active',
    });

    const usageBeforeReplay = await fixture.admin.query<{ events: number }>(
      `SELECT count(*)::int AS events FROM "${fixture.schema}".usage_events`,
    );

    // 4. Redeliver the original suspension with its original expected revision.
    // The historical replay result must reflect revision 2 / suspended while
    // leaving the current binding active at revision 4.
    expect(await reviewControl.apply(suspension)).toEqual({
      status: 'replayed',
      revision: '2',
      state: 'suspended',
    });
    expect(await reviewControl.read()).toMatchObject({
      revision: '4',
      state: 'active',
    });

    // 5. Redeliver the original resumption with its original expected revision.
    // The historical replay result must reflect revision 3 / active while
    // leaving the current binding active at revision 4.
    expect(await reviewControl.apply(resumption)).toEqual({
      status: 'replayed',
      revision: '3',
      state: 'active',
    });
    expect(await reviewControl.read()).toMatchObject({
      revision: '4',
      state: 'active',
    });

    // Check current lifecycle state, repository bindings and audit receipt rows
    // separately from the historical replay responses above.
    const reviewLifecycle = await fixture.admin.query<{ revision: string; state: string }>(
      `SELECT revision::text, state FROM "${fixture.schema}".installation_lifecycle_state WHERE tenant_id=$1 AND installation_id=$2`,
      [fixture.tenantId, fixture.installationId],
    );
    expect(reviewLifecycle.rows).toEqual([{ revision: '4', state: 'active' }]);

    const reviewReceipts = await fixture.admin.query<{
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
    expect(reviewReceipts.rows).toEqual([
      {
        delivery_id: initialDeliveryId,
        expected_revision: '0',
        revision: '1',
        state: 'active',
      },
      {
        delivery_id: suspension.deliveryId,
        expected_revision: '1',
        revision: '2',
        state: 'suspended',
      },
      {
        delivery_id: resumption.deliveryId,
        expected_revision: '2',
        revision: '3',
        state: 'active',
      },
      {
        delivery_id: removal.deliveryId,
        expected_revision: '3',
        revision: '4',
        state: 'active',
      },
    ]);

    const bindingState = await fixture.admin.query<{
      github_repo_id: string;
      archived: boolean;
      review_binding: boolean;
      planner_binding: boolean;
    }>(
      `SELECT r.github_repo_id::text,
              r.archived,
              EXISTS(SELECT 1 FROM "${fixture.schema}".repository_installation_bindings b
                     WHERE b.tenant_id=r.tenant_id AND b.repository_id=r.id AND b.app_namespace='review') AS review_binding,
              EXISTS(SELECT 1 FROM "${fixture.schema}".repository_installation_bindings b
                     WHERE b.tenant_id=r.tenant_id AND b.repository_id=r.id AND b.app_namespace='planner') AS planner_binding
       FROM "${fixture.schema}".repositories r
       WHERE r.tenant_id=$1
       ORDER BY r.github_repo_id`,
      [fixture.tenantId],
    );
    expect(bindingState.rows).toEqual([
      {
        github_repo_id: retainedRepo.id,
        archived: false,
        review_binding: true,
        planner_binding: withPlanner,
      },
      {
        github_repo_id: removedRepo.id,
        archived: false,
        review_binding: false,
        planner_binding: withPlanner,
      },
    ]);

    // Removed repository work admitted before removal still cannot execute.
    let removedCallbackRan = false;
    await expect(
      execution.run(requestFor(removedCapture.runId, removedRepo, 11), async () => {
        removedCallbackRan = true;
        return completed({} as ReviewExecutionSnapshot);
      }),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    expect(removedCallbackRan).toBe(false);

    // Retained repository remains usable after scope change and late replays.
    const retainedCapture = await admit(retainedRepositoryId, retainedRepo, 12);
    await fixture.admin.query(
      `INSERT INTO "${fixture.schema}".usage_reservations(id,tenant_id,account_id,review_run_id,idempotency_key,requested_units,requested_cost_micros) VALUES($1,$2,$3,$4,$5,1,0)`,
      [
        randomUUID(),
        fixture.tenantId,
        account.rows[0]!.id,
        retainedCapture.runId,
        `retained:${retainedCapture.runId}`,
      ],
    );
    const retainedResult = await execution.run(
      requestFor(retainedCapture.runId, retainedRepo, 12),
      async (snapshot) => completed(snapshot),
    );
    expect(retainedResult.outcome.status).toBe('completed');
    expect(retainedResult.replayed).toBe(false);

    let retainedReplayCallbackRan = false;
    const retainedReplay = await execution.run(
      requestFor(retainedCapture.runId, retainedRepo, 12),
      async () => {
        retainedReplayCallbackRan = true;
        return completed({} as ReviewExecutionSnapshot);
      },
    );
    expect(retainedReplayCallbackRan).toBe(false);
    expect(retainedReplay.replayed).toBe(true);
    expect(retainedReplay.evidenceDigest).toBe(retainedResult.evidenceDigest);
    expect(retainedReplay.outcome).toEqual(retainedResult.outcome);

    const afterExecution = await fixture.admin.query<{
      review_receipts: number;
      events: number;
      removed_evidence: number;
      retained_evidence: number;
    }>(
      `SELECT (SELECT count(*)::int FROM "${fixture.schema}".installation_lifecycle_receipts WHERE tenant_id=$1 AND installation_id=$2) AS review_receipts,
              (SELECT count(*)::int FROM "${fixture.schema}".usage_events) AS events,
              (SELECT count(*)::int FROM "${fixture.schema}".review_execution_evidence WHERE review_run_id=$3) AS removed_evidence,
              (SELECT count(*)::int FROM "${fixture.schema}".review_execution_evidence WHERE review_run_id=$4) AS retained_evidence`,
      [fixture.tenantId, fixture.installationId, removedCapture.runId, retainedCapture.runId],
    );
    expect(afterExecution.rows[0]).toEqual({
      review_receipts: 4,
      events: usageBeforeReplay.rows[0]!.events,
      removed_evidence: 0,
      retained_evidence: 1,
    });

    if (withPlanner) {
      expect(await plannerControl!.read()).toEqual(plannerBefore);
      const plannerLifecycle = await fixture.admin.query<{ revision: string; state: string }>(
        `SELECT revision::text, state FROM "${fixture.schema}".installation_lifecycle_state WHERE tenant_id=$1 AND installation_id=$2`,
        [fixture.tenantId, plannerInstallationId],
      );
      expect(plannerLifecycle.rows).toEqual([{ revision: '1', state: 'active' }]);
      const plannerReceipts = await fixture.admin.query<{
        delivery_id: string;
        expected_revision: string;
        revision: string;
        state: string;
      }>(
        `SELECT delivery_id, expected_revision::text, revision::text, state
         FROM "${fixture.schema}".installation_lifecycle_receipts
         WHERE tenant_id=$1 AND installation_id=$2
         ORDER BY revision`,
        [fixture.tenantId, plannerInstallationId],
      );
      expect(plannerReceipts.rows).toEqual([
        {
          delivery_id: plannerActivationDeliveryId,
          expected_revision: '0',
          revision: '1',
          state: 'active',
        },
      ]);
    }
  } finally {
    await plannerControl?.close();
    await fixture.close();
  }
}

describe.skipIf(!enabled)('installation late delivery replay after scope change', () => {
  it('returns historical replay results without reverting current state or removed scope', async () => {
    await runLateReplayScenario(false);
  }, 60_000);

  it('keeps an independent planner binding unchanged across review scope changes and late replays', async () => {
    await runLateReplayScenario(true);
  }, 60_000);
});
