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
const repositories = [
  {
    id: '301',
    ownerId: '42',
    fullName: 'installation-org/example',
    defaultBranch: 'main',
    archived: false,
  },
  {
    id: '302',
    ownerId: '42',
    fullName: 'installation-org/second',
    defaultBranch: 'main',
    archived: false,
  },
] as const;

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

function captureFor(pullNumber: number) {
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
}

describe.skipIf(!enabled)('suspended Review with Planner scope churn', () => {
  it('keeps Review admission and execution closed through Planner remove, restore and add replay', async () => {
    const fixture = await startInstallationLifecycleFixture();
    let plannerControl: InstallationControlDatabase | undefined;
    try {
      const reviewControl = fixture.store();
      const admission = openCommitSnapshotStore(fixture.tenantDatabase);
      const execution = openReviewExecutionStore(fixture.tenantDatabase);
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
              title: 'Planner scope churn boundary',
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

      const reviewInitial = await reviewControl.read();
      const reviewAdd = {
        deliveryId: randomUUID(),
        expectedRevision: reviewInitial.revision,
        expectedBinding: reviewInitial,
        observation: fixture.observation({ repositories: [...repositories] }),
      };
      expect(await reviewControl.apply(reviewAdd)).toEqual({
        status: 'applied',
        revision: '1',
        state: 'active',
      });
      const repoRows = await fixture.admin.query<{ id: string; github_repo_id: string }>(
        `SELECT id,github_repo_id::text FROM "${fixture.schema}".repositories WHERE tenant_id=$1 ORDER BY github_repo_id`,
        [fixture.tenantId],
      );
      repositoryId = repoRows.rows.find((row) => row.github_repo_id === '301')!.id;

      const plannerInstallationId = randomUUID();
      const plannerRole = 'planner_scope_control';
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
      const plannerObservation = (
        repos: readonly (typeof repositories)[number][],
      ): LifecycleControlObservation => ({
        state: 'active',
        installationId: '102',
        appId: '202',
        accountId: '42',
        suspendedAt: null,
        repositories: [...repos],
      });
      const plannerAdd = {
        deliveryId: randomUUID(),
        expectedRevision: plannerInitial.revision,
        expectedBinding: plannerInitial,
        observation: plannerObservation(repositories),
      };
      expect(await plannerControl.apply(plannerAdd)).toEqual({
        status: 'applied',
        revision: '1',
        state: 'active',
      });

      const account = await fixture.admin.query<{ id: string }>(
        `INSERT INTO "${fixture.schema}".usage_ledger_accounts(tenant_id,review_unit_balance,safety_reserve_units) VALUES($1,10,0) RETURNING id`,
        [fixture.tenantId],
      );
      const waiting = await Promise.all([admit(7), admit(8)]);
      for (const capture of waiting)
        await fixture.admin.query(
          `INSERT INTO "${fixture.schema}".usage_reservations(id,tenant_id,account_id,review_run_id,idempotency_key,requested_units,requested_cost_micros) VALUES($1,$2,$3,$4,$5,1,0)`,
          [
            randomUUID(),
            fixture.tenantId,
            account.rows[0]!.id,
            capture.runId,
            `waiting:${capture.runId}`,
          ],
        );
      const positive = await execution.run(requestFor(waiting[0]!.runId, 7), async (snapshot) =>
        completed(snapshot),
      );
      expect(positive.outcome.status).toBe('completed');
      expect(positive.replayed).toBe(false);

      const beforeSuspend = await reviewControl.read();
      expect(
        await reviewControl.apply({
          deliveryId: randomUUID(),
          expectedRevision: beforeSuspend.revision,
          expectedBinding: beforeSuspend,
          observation: fixture.observation({
            state: 'suspended',
            suspendedAt: '2026-11-13T12:00:00.000Z',
            repositories: [],
          }),
        }),
      ).toEqual({ status: 'applied', revision: '2', state: 'suspended' });

      const assertDeniedBoundary = async (
        expectedPlannerRevision: string,
        expectedPlannerReceipts: number,
        expectedPlannerFirstRepository: boolean,
      ) => {
        expect(await reviewControl.read()).toMatchObject({ revision: '2', state: 'suspended' });
        let captureCallbackRan = false;
        await expect(
          admission.admit(
            {
              tenantId: fixture.tenantId,
              repositoryId,
              app: 'review',
              pullNumber: 90 + expectedPlannerReceipts,
              expectedHeadSha: head,
            },
            async () => {
              captureCallbackRan = true;
              return {
                snapshot: captureFor(90 + expectedPlannerReceipts),
                pullRequest: {
                  title: 'Denied',
                  authorLogin: 'fixture-author',
                  baseRef: 'main',
                  headRef: 'denied',
                  state: 'open',
                },
              };
            },
          ),
        ).rejects.toMatchObject({ reason: 'unavailable' });
        expect(captureCallbackRan).toBe(false);
        for (const capture of waiting) {
          let callbackRan = false;
          await expect(
            execution.run(requestFor(capture.runId, capture.pullNumber), async () => {
              callbackRan = true;
              return completed({} as ReviewExecutionSnapshot);
            }),
          ).rejects.toMatchObject({ reason: 'unavailable' });
          expect(callbackRan).toBe(false);
        }
        const counts = await fixture.admin.query<{
          reviewReceipts: number;
          plannerReceipts: number;
          events: number;
          waitingEvidence: number;
          admissionRows: number;
        }>(
          `SELECT (SELECT count(*)::int FROM "${fixture.schema}".installation_lifecycle_receipts WHERE installation_id=$1) AS "reviewReceipts",
                  (SELECT count(*)::int FROM "${fixture.schema}".installation_lifecycle_receipts WHERE installation_id=$2) AS "plannerReceipts",
                  (SELECT count(*)::int FROM "${fixture.schema}".usage_events) AS events,
                  (SELECT count(*)::int FROM "${fixture.schema}".review_execution_evidence WHERE review_run_id=ANY($3::uuid[])) AS "waitingEvidence",
                  (SELECT count(*)::int FROM "${fixture.schema}".commit_snapshots WHERE pull_request_id IN (SELECT id FROM "${fixture.schema}".pull_requests WHERE github_pr_number >= 90)) AS "admissionRows"`,
          [fixture.installationId, plannerInstallationId, waiting.map((capture) => capture.runId)],
        );
        expect(counts.rows[0]).toEqual({
          reviewReceipts: 2,
          plannerReceipts: expectedPlannerReceipts,
          events: 0,
          waitingEvidence: 1,
          admissionRows: 0,
        });
        expect(await plannerControl!.read()).toMatchObject({
          revision: expectedPlannerRevision,
          state: 'active',
        });
        const currentBindings = await fixture.admin.query<{
          github_repo_id: string;
          review_binding: boolean;
          planner_binding: boolean;
        }>(
          `SELECT r.github_repo_id::text,
                  EXISTS(SELECT 1 FROM "${fixture.schema}".repository_installation_bindings b WHERE b.repository_id=r.id AND b.app_namespace='review') AS review_binding,
                  EXISTS(SELECT 1 FROM "${fixture.schema}".repository_installation_bindings b WHERE b.repository_id=r.id AND b.app_namespace='planner') AS planner_binding
           FROM "${fixture.schema}".repositories r WHERE r.tenant_id=$1 ORDER BY r.github_repo_id`,
          [fixture.tenantId],
        );
        expect(currentBindings.rows).toEqual([
          {
            github_repo_id: '301',
            review_binding: false,
            planner_binding: expectedPlannerFirstRepository,
          },
          { github_repo_id: '302', review_binding: false, planner_binding: true },
        ]);
      };

      const removeState = await plannerControl.read();
      expect(
        await plannerControl.apply({
          deliveryId: randomUUID(),
          expectedRevision: removeState.revision,
          expectedBinding: removeState,
          observation: plannerObservation([repositories[1]!]),
        }),
      ).toEqual({ status: 'applied', revision: '2', state: 'active' });
      await assertDeniedBoundary('2', 3, false);
      const restoreState = await plannerControl.read();
      expect(
        await plannerControl.apply({
          deliveryId: randomUUID(),
          expectedRevision: restoreState.revision,
          expectedBinding: restoreState,
          observation: plannerObservation(repositories),
        }),
      ).toEqual({ status: 'applied', revision: '3', state: 'active' });
      await assertDeniedBoundary('3', 4, true);
      expect(await plannerControl.apply(plannerAdd)).toEqual({
        status: 'replayed',
        revision: '1',
        state: 'active',
      });
      await assertDeniedBoundary('3', 4, true);

      const bindings = await fixture.admin.query<{
        repository: string;
        reviewBinding: boolean;
        plannerBinding: boolean;
      }>(
        `SELECT r.github_repo_id::text AS repository,
                EXISTS(SELECT 1 FROM "${fixture.schema}".repository_installation_bindings b WHERE b.repository_id=r.id AND b.app_namespace='review') AS "reviewBinding",
                EXISTS(SELECT 1 FROM "${fixture.schema}".repository_installation_bindings b WHERE b.repository_id=r.id AND b.app_namespace='planner') AS "plannerBinding"
         FROM "${fixture.schema}".repositories r WHERE r.tenant_id=$1 ORDER BY r.github_repo_id`,
        [fixture.tenantId],
      );
      expect(bindings.rows).toEqual([
        { repository: '301', reviewBinding: false, plannerBinding: true },
        { repository: '302', reviewBinding: false, plannerBinding: true },
      ]);
      const audit = await fixture.admin.query<{
        reviewRevision: string;
        reviewState: string;
        plannerRevision: string;
        plannerState: string;
        receipts: number;
      }>(
        `SELECT (SELECT revision::text FROM "${fixture.schema}".installation_lifecycle_state WHERE installation_id=$1) AS "reviewRevision",
                (SELECT state FROM "${fixture.schema}".installation_lifecycle_state WHERE installation_id=$1) AS "reviewState",
                (SELECT revision::text FROM "${fixture.schema}".installation_lifecycle_state WHERE installation_id=$2) AS "plannerRevision",
                (SELECT state FROM "${fixture.schema}".installation_lifecycle_state WHERE installation_id=$2) AS "plannerState",
                (SELECT count(*)::int FROM "${fixture.schema}".installation_lifecycle_receipts) AS receipts`,
        [fixture.installationId, plannerInstallationId],
      );
      expect(audit.rows).toEqual([
        {
          reviewRevision: '2',
          reviewState: 'suspended',
          plannerRevision: '3',
          plannerState: 'active',
          receipts: 5,
        },
      ]);
    } finally {
      await plannerControl?.close();
      await fixture.close();
    }
  }, 60_000);
});
