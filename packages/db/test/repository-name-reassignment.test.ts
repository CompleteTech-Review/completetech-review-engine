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

describe.skipIf(!enabled)('repository name reassignment identity gates', () => {
  it('isolates reused names by numeric identity across reconciliation and replay', async () => {
    const fixture = await startInstallationLifecycleFixture();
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
    const admit = (repositoryId: string, githubId: string, name: string) => {
      const [owner, repo] = name.split('/');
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
            title: 'Repository name reassignment fixture',
            authorLogin: 'fixture-author',
            baseRef: 'main',
            headRef: 'topic',
            state: 'open',
          },
        }),
      );
    };
    const run = (runId: string, repository: string) =>
      execution.run(
        {
          tenantId: fixture.tenantId,
          runId,
          expectedHeadSha: head,
          expectedRepository: repository,
          expectedPullRequestNumber: 7,
          configuration: {
            mode: 'mock',
            model: 'ctr-mock/heuristic-v1',
            configurationVersion: 'mock-v1',
            timeoutMs: 1000,
          },
        },
        async (snapshot) => completed(snapshot),
      );

    try {
      const initial = await control.read();
      const originalDelivery = randomUUID();
      const originalObservation = fixture.observation({
        repositories: [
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
            fullName: 'installation-org/retained',
            defaultBranch: 'main',
            archived: false,
          },
        ],
      });
      expect(
        await control.apply({
          deliveryId: originalDelivery,
          expectedRevision: initial.revision,
          expectedBinding: initial,
          observation: originalObservation,
        }),
      ).toMatchObject({ status: 'applied', revision: '1' });

      const beforeRows = await fixture.admin.query<{
        id: string;
        github_repo_id: string;
        full_name: string;
      }>(
        `SELECT id,github_repo_id::text,full_name FROM "${fixture.schema}".repositories WHERE tenant_id=$1 ORDER BY github_repo_id`,
        [fixture.tenantId],
      );
      const old = beforeRows.rows.find((row) => row.github_repo_id === '301')!;
      const sibling = beforeRows.rows.find((row) => row.github_repo_id === '302')!;
      const oldCapture = await admit(old.id, '301', 'installation-org/example');
      const siblingCapture = await admit(sibling.id, '302', sibling.full_name);

      const beforeTransition = await control.read();
      const reassignment = fixture.observation({
        repositories: [
          {
            id: '303',
            ownerId: '42',
            fullName: 'installation-org/example',
            defaultBranch: 'main',
            archived: false,
          },
          {
            id: '302',
            ownerId: '42',
            fullName: 'installation-org/retained',
            defaultBranch: 'main',
            archived: false,
          },
        ],
      });
      const reassignmentDelivery = randomUUID();
      expect(
        await control.apply({
          deliveryId: reassignmentDelivery,
          expectedRevision: beforeTransition.revision,
          expectedBinding: beforeTransition,
          observation: reassignment,
        }),
      ).toMatchObject({ status: 'applied', revision: '2' });

      const afterRows = await fixture.admin.query<{
        id: string;
        github_repo_id: string;
        full_name: string;
      }>(
        `SELECT id,github_repo_id::text,full_name FROM "${fixture.schema}".repositories WHERE tenant_id=$1 ORDER BY github_repo_id`,
        [fixture.tenantId],
      );
      const replacement = afterRows.rows.find((row) => row.github_repo_id === '303')!;
      const retired = afterRows.rows.find((row) => row.github_repo_id === '301')!;
      const retained = afterRows.rows.find((row) => row.github_repo_id === '302')!;
      expect(retired).toMatchObject({ id: old.id, full_name: `~ctr-retired/${old.id}` });
      expect(replacement).toMatchObject({
        full_name: 'installation-org/example',
      });
      expect(replacement.id).not.toBe(old.id);
      expect(retained).toMatchObject({ id: sibling.id, full_name: sibling.full_name });

      await expect(admit(old.id, '301', 'installation-org/example')).rejects.toMatchObject({
        name: 'SnapshotAdmissionError',
        reason: 'missing_binding',
      });
      await expect(admit(old.id, '303', 'installation-org/example')).rejects.toMatchObject({
        name: 'SnapshotAdmissionError',
        reason: 'missing_binding',
      });
      await expect(admit(replacement.id, '301', 'installation-org/example')).rejects.toThrow();
      await expect(admit(replacement.id, '303', 'installation-org/old-name')).rejects.toThrow();

      let oldExecutionInvoked = false;
      await expect(
        execution.run(
          {
            tenantId: fixture.tenantId,
            runId: oldCapture.runId,
            expectedHeadSha: head,
            expectedRepository: 'installation-org/example',
            expectedPullRequestNumber: 7,
            configuration: {
              mode: 'mock',
              model: 'ctr-mock/heuristic-v1',
              configurationVersion: 'mock-v1',
              timeoutMs: 1000,
            },
          },
          async () => {
            oldExecutionInvoked = true;
            throw new Error('old repository identity must not reach execution');
          },
        ),
      ).rejects.toMatchObject({ reason: 'unavailable' });
      expect(oldExecutionInvoked).toBe(false);

      const fresh = await admit(replacement.id, '303', replacement.full_name);
      expect((await run(fresh.runId, replacement.full_name)).outcome.status).toBe('completed');
      const retainedFresh = await admit(retained.id, '302', retained.full_name);
      expect((await run(retainedFresh.runId, retained.full_name)).outcome.status).toBe('completed');
      expect((await run(siblingCapture.runId, sibling.full_name)).outcome.status).toBe('completed');

      const receiptsBeforeReplay = await fixture.admin.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM "${fixture.schema}".installation_lifecycle_receipts`,
      );
      const beforeReplay = await control.read();
      expect(
        await control.apply({
          deliveryId: originalDelivery,
          expectedRevision: beforeReplay.revision,
          expectedBinding: beforeReplay,
          observation: originalObservation,
        }),
      ).toEqual({ status: 'replayed', revision: '1', state: 'active' });
      expect(await control.read()).toEqual(beforeReplay);
      const afterReplayRows = await fixture.admin.query<{
        id: string;
        github_repo_id: string;
        full_name: string;
      }>(
        `SELECT id,github_repo_id::text,full_name FROM "${fixture.schema}".repositories WHERE tenant_id=$1 ORDER BY github_repo_id`,
        [fixture.tenantId],
      );
      expect(afterReplayRows.rows).toEqual(afterRows.rows);
      const receiptsAfterReplay = await fixture.admin.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM "${fixture.schema}".installation_lifecycle_receipts`,
      );
      expect(receiptsAfterReplay.rows[0]?.count).toBe(receiptsBeforeReplay.rows[0]?.count);
    } finally {
      await fixture.close();
    }
  }, 60_000);
});
