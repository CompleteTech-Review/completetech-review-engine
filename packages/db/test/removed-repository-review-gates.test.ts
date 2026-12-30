import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openCommitSnapshotStore } from '../src/commit-snapshot-store.js';
import { openReviewExecutionStore } from '../src/review-execution-store.js';
import { startInstallationLifecycleFixture } from './support/installation-lifecycle-fixture.js';

const enabled =
  process.env['DB_TESTS_REQUIRED'] === '1' || process.env['CTR_FIXTURE_TESTS'] === '1';
const head = 'a'.repeat(40);

describe.skipIf(!enabled)('removed repository admission and execution gates', () => {
  it('rejects a removed repository after scope reconciliation and preserves the retained repository', async () => {
    const fixture = await startInstallationLifecycleFixture();
    const control = fixture.store();
    const admission = openCommitSnapshotStore(fixture.tenantDatabase);
    const execution = openReviewExecutionStore(fixture.tenantDatabase);
    const captureFor = (githubRepositoryId: string, owner: string, repo: string) => {
      const capture = {
        schemaVersion: 1 as const,
        app: 'review' as const,
        installationId: '101',
        repositoryId: githubRepositoryId,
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
            title: 'Lifecycle gate fixture',
            authorLogin: 'fixture-author',
            baseRef: 'main',
            headRef: 'topic',
            state: 'open',
          },
        }),
      );
    };
    try {
      const initial = await control.read();
      const deliveryId = randomUUID();
      expect(
        await control.apply({
          deliveryId,
          expectedRevision: initial.revision,
          expectedBinding: initial,
          observation: fixture.observation(),
        }),
      ).toMatchObject({ status: 'applied', revision: '1' });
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
      const earlier = await admit(removed.id, removed.github_repo_id, removed.full_name);
      const retainedCapture = await admit(retained.id, retained.github_repo_id, retained.full_name);

      const beforeReceipts = await fixture.admin.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM "${fixture.schema}".installation_lifecycle_receipts`,
      );
      const beforeRevision = await control.read();
      const nextObservation = fixture.observation({
        repositories: fixture
          .observation()
          .repositories.filter((repository) => repository.id === '302'),
      });
      const removalDelivery = randomUUID();
      const applied = await control.apply({
        deliveryId: removalDelivery,
        expectedRevision: beforeRevision.revision,
        expectedBinding: beforeRevision,
        observation: nextObservation,
      });
      expect(applied).toMatchObject({ status: 'applied', revision: '2' });
      const afterRemoval = await control.read();

      await expect(
        admit(removed.id, removed.github_repo_id, removed.full_name),
      ).rejects.toMatchObject({
        name: 'SnapshotAdmissionError',
        reason: 'missing_binding',
      });
      await expect(
        execution.run(
          {
            tenantId: fixture.tenantId,
            runId: earlier.runId,
            expectedHeadSha: head,
            expectedRepository: removed.full_name,
            expectedPullRequestNumber: 7,
            configuration: {
              mode: 'mock',
              model: 'ctr-mock/heuristic-v1',
              configurationVersion: 'mock-v1',
              timeoutMs: 1000,
            },
          },
          async () => {
            throw new Error('removed capture must not reach execution');
          },
        ),
      ).rejects.toMatchObject({ reason: 'unavailable' });

      const retainedFresh = await admit(retained.id, retained.github_repo_id, retained.full_name);
      const retainedExecution = await execution.run(
        {
          tenantId: fixture.tenantId,
          runId: retainedFresh.runId,
          expectedHeadSha: head,
          expectedRepository: retained.full_name,
          expectedPullRequestNumber: 7,
          configuration: {
            mode: 'mock',
            model: 'ctr-mock/heuristic-v1',
            configurationVersion: 'mock-v1',
            timeoutMs: 1000,
          },
        },
        async (snapshot) => ({
          status: 'completed',
          decision: 'non_blocking',
          result: { repository: snapshot.repository },
          publication: null,
        }),
      );
      expect(retainedExecution.outcome.status).toBe('completed');
      expect(retainedCapture.runId).toBeTruthy();

      expect(
        await control.apply({
          deliveryId: removalDelivery,
          expectedRevision: afterRemoval.revision,
          expectedBinding: afterRemoval,
          observation: nextObservation,
        }),
      ).toEqual({ status: 'replayed', revision: '2', state: 'active' });
      expect(await control.read()).toEqual(afterRemoval);
      const afterReceipts = await fixture.admin.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM "${fixture.schema}".installation_lifecycle_receipts`,
      );
      expect(afterReceipts.rows[0]?.count).toBe(beforeReceipts.rows[0]!.count + 1);
    } finally {
      await fixture.close();
    }
  }, 60_000);
});
