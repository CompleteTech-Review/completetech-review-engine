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

const initialHead = 'a'.repeat(40);
const absentHead = 'd'.repeat(40);
const restoredHead = 'e'.repeat(40);
const afterReplayHead = 'f'.repeat(40);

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

interface RepositoryRow {
  id: string;
  tenant_id: string;
  organization_id: string;
  installation_id: string;
  github_repo_id: string;
  full_name: string;
}

interface ReceiptRow {
  delivery_id: string;
  expected_revision: string;
  revision: string;
  state: string;
  observation: { repositories: Array<{ id: string; fullName: string }> };
  observation_sha256: string;
  hash_matches: boolean;
}

describe.skipIf(!enabled)('repository scope removal and restoration', () => {
  it('refuses admission while absent, restores eligibility on re-addition, and ignores delayed removal replay', async () => {
    const fixture = await startInstallationLifecycleFixture();
    const control = fixture.store();
    const admission = openCommitSnapshotStore(fixture.tenantDatabase);
    const execution = openReviewExecutionStore(fixture.tenantDatabase);

    const captureFor = (
      githubRepositoryId: string,
      owner: string,
      repo: string,
      headSha: string,
    ) => {
      const capture = {
        schemaVersion: 1 as const,
        app: 'review' as const,
        installationId: 101,
        repositoryId: Number(githubRepositoryId),
        owner,
        repo,
        pullNumber: 7,
        headSha,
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

    const admit = (repositoryId: string, githubId: string, name: string, headSha: string) => {
      const [owner, repo] = name.split('/');
      return admission.admit(
        {
          tenantId: fixture.tenantId,
          repositoryId,
          app: 'review',
          pullNumber: 7,
          expectedHeadSha: headSha,
        },
        async () => ({
          snapshot: captureFor(githubId, owner!, repo!, headSha),
          pullRequest: {
            title: 'Scope restoration fixture',
            authorLogin: 'fixture-author',
            baseRef: 'main',
            headRef: 'topic',
            state: 'open',
          },
        }),
      );
    };

    const runMock = (
      runId: string,
      headSha: string,
      repository: string,
      handler: (snapshot: ReviewExecutionSnapshot) => Promise<ReviewExecutionOutcome> = async (
        snapshot,
      ) => completed(snapshot),
    ) =>
      execution.run(
        {
          tenantId: fixture.tenantId,
          runId,
          expectedHeadSha: headSha,
          expectedRepository: repository,
          expectedPullRequestNumber: 7,
          configuration: {
            mode: 'mock',
            model: 'ctr-mock/heuristic-v1',
            configurationVersion: 'mock-v1',
            timeoutMs: 1000,
          },
        },
        handler,
      );

    const readRepositories = () =>
      fixture.admin.query<RepositoryRow>(
        `SELECT id,tenant_id,organization_id,installation_id,github_repo_id::text,full_name
         FROM "${fixture.schema}".repositories
         WHERE tenant_id=$1
         ORDER BY github_repo_id`,
        [fixture.tenantId],
      );

    const readBoundGithubIds = async () => {
      const result = await fixture.admin.query<{ github_repo_id: string }>(
        `SELECT r.github_repo_id::text AS github_repo_id
         FROM "${fixture.schema}".repository_installation_bindings b
         JOIN "${fixture.schema}".repositories r
           ON r.id=b.repository_id AND r.tenant_id=b.tenant_id
         WHERE b.tenant_id=$1 AND b.installation_id=$2 AND b.app_namespace='review'
         ORDER BY r.github_repo_id`,
        [fixture.tenantId, fixture.installationId],
      );
      return result.rows.map((row) => row.github_repo_id);
    };

    const bothRepositories = [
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
    ];
    const retainedOnly = [bothRepositories[1]!];

    try {
      const initial = await control.read();
      const initialDelivery = randomUUID();
      const initialObservation = fixture.observation({ repositories: bothRepositories });
      expect(
        await control.apply({
          deliveryId: initialDelivery,
          expectedRevision: initial.revision,
          expectedBinding: initial,
          observation: initialObservation,
        }),
      ).toEqual({ status: 'applied', revision: '1', state: 'active' });

      const initialRepos = await readRepositories();
      expect(initialRepos.rows).toEqual([
        expect.objectContaining({
          tenant_id: fixture.tenantId,
          organization_id: fixture.organizationId,
          installation_id: fixture.installationId,
          github_repo_id: '301',
          full_name: 'installation-org/example',
        }),
        expect.objectContaining({
          tenant_id: fixture.tenantId,
          organization_id: fixture.organizationId,
          installation_id: fixture.installationId,
          github_repo_id: '302',
          full_name: 'installation-org/retained',
        }),
      ]);
      const target = initialRepos.rows[0]!;
      const retained = initialRepos.rows[1]!;

      const earlier = await admit(target.id, target.github_repo_id, target.full_name, initialHead);
      const retainedInitial = await admit(
        retained.id,
        retained.github_repo_id,
        retained.full_name,
        initialHead,
      );
      expect(earlier.replayed).toBe(false);
      expect(retainedInitial.replayed).toBe(false);

      // Remove repository 301 via an authoritative complete observation.
      const beforeRemoval = await control.read();
      const removalDelivery = randomUUID();
      const removalObservation = fixture.observation({ repositories: retainedOnly });
      expect(
        await control.apply({
          deliveryId: removalDelivery,
          expectedRevision: beforeRemoval.revision,
          expectedBinding: beforeRemoval,
          observation: removalObservation,
        }),
      ).toEqual({ status: 'applied', revision: '2', state: 'active' });
      const afterRemoval = await control.read();
      expect(afterRemoval).toEqual({
        ...initial,
        revision: '2',
        state: 'active',
      });
      expect(await readBoundGithubIds()).toEqual(['302']);

      // Fresh admission is refused while absent and leaves no snapshot behind.
      await expect(
        admit(target.id, target.github_repo_id, target.full_name, absentHead),
      ).rejects.toMatchObject({
        name: 'SnapshotAdmissionError',
        reason: 'missing_binding',
      });
      const absentSnapshots = await fixture.admin.query<{ count: number }>(
        `SELECT count(*)::int AS count
         FROM "${fixture.schema}".commit_snapshots
         WHERE tenant_id=$1 AND repository_id=$2 AND head_sha=$3`,
        [fixture.tenantId, target.id, absentHead],
      );
      expect(absentSnapshots.rows[0]?.count).toBe(0);

      // Pre-removal capture cannot enter mock execution while absent.
      let removedExecutionInvoked = false;
      await expect(
        runMock(earlier.runId, initialHead, target.full_name, async () => {
          removedExecutionInvoked = true;
          throw new Error('removed capture must not reach execution');
        }),
      ).rejects.toMatchObject({ reason: 'unavailable' });
      expect(removedExecutionInvoked).toBe(false);

      // Unaffected repository remains eligible for admission and mock execution.
      const retainedWhileAbsent = await admit(
        retained.id,
        retained.github_repo_id,
        retained.full_name,
        absentHead,
      );
      expect(
        (await runMock(retainedWhileAbsent.runId, absentHead, retained.full_name)).outcome.status,
      ).toBe('completed');

      // Re-add the same numeric repository via a new authoritative observation.
      const restorationDelivery = randomUUID();
      const restorationObservation = fixture.observation({ repositories: bothRepositories });
      expect(
        await control.apply({
          deliveryId: restorationDelivery,
          expectedRevision: afterRemoval.revision,
          expectedBinding: afterRemoval,
          observation: restorationObservation,
        }),
      ).toEqual({ status: 'applied', revision: '3', state: 'active' });
      const afterRestoration = await control.read();
      expect(afterRestoration).toEqual({
        ...initial,
        revision: '3',
        state: 'active',
      });
      expect(await readBoundGithubIds()).toEqual(['301', '302']);

      // Tenant, organization, installation, and internal repository IDs stay stable.
      const restoredRepos = await readRepositories();
      expect(restoredRepos.rows).toEqual([target, retained]);

      // A fresh head for the restored repository is eligible for admission and mock execution.
      const restoredCapture = await admit(
        target.id,
        target.github_repo_id,
        target.full_name,
        restoredHead,
      );
      expect(restoredCapture.replayed).toBe(false);
      expect(restoredCapture.tenantId).toBe(fixture.tenantId);
      expect(restoredCapture.headSha).toBe(restoredHead);
      expect(
        (await runMock(restoredCapture.runId, restoredHead, target.full_name)).outcome.status,
      ).toBe('completed');

      // Unaffected repository continues to work after restoration.
      const retainedAfterRestore = await admit(
        retained.id,
        retained.github_repo_id,
        retained.full_name,
        restoredHead,
      );
      expect(
        (await runMock(retainedAfterRestore.runId, restoredHead, retained.full_name)).outcome
          .status,
      ).toBe('completed');

      // Delayed replay of the original removal delivery cannot revoke the restored binding.
      expect(
        await control.apply({
          deliveryId: removalDelivery,
          expectedRevision: afterRestoration.revision,
          expectedBinding: afterRestoration,
          observation: removalObservation,
        }),
      ).toEqual({ status: 'replayed', revision: '2', state: 'active' });
      expect(await control.read()).toEqual(afterRestoration);
      expect(await readBoundGithubIds()).toEqual(['301', '302']);

      // A fresh head remains eligible after the delayed replay.
      const afterReplayCapture = await admit(
        target.id,
        target.github_repo_id,
        target.full_name,
        afterReplayHead,
      );
      expect(afterReplayCapture.replayed).toBe(false);
      expect(
        (await runMock(afterReplayCapture.runId, afterReplayHead, target.full_name)).outcome.status,
      ).toBe('completed');

      // A new delivery carrying a stale revision cannot overwrite the restored binding.
      await expect(
        control.apply({
          deliveryId: randomUUID(),
          expectedRevision: beforeRemoval.revision,
          expectedBinding: beforeRemoval,
          observation: removalObservation,
        }),
      ).rejects.toMatchObject({
        name: 'InstallationControlDatabaseError',
        reason: 'unavailable',
      });
      expect(await control.read()).toEqual(afterRestoration);
      expect(await readBoundGithubIds()).toEqual(['301', '302']);

      // Verify immutable revision and audit receipts for all applied transitions.
      const receipts = await fixture.admin.query<ReceiptRow>(
        `SELECT delivery_id,
                expected_revision::text,
                revision::text,
                state,
                observation,
                observation_sha256,
                observation_sha256 = pg_catalog.encode(
                  pg_catalog.sha256(pg_catalog.convert_to(observation::text, 'UTF8')),
                  'hex'
                ) AS hash_matches
         FROM "${fixture.schema}".installation_lifecycle_receipts
         WHERE tenant_id=$1 AND installation_id=$2
         ORDER BY revision`,
        [fixture.tenantId, fixture.installationId],
      );
      expect(receipts.rows).toHaveLength(3);
      expect(receipts.rows[0]).toMatchObject({
        delivery_id: initialDelivery,
        expected_revision: '0',
        revision: '1',
        state: 'active',
        hash_matches: true,
      });
      expect(receipts.rows[0]!.observation.repositories.map((repo) => repo.id)).toEqual([
        '301',
        '302',
      ]);
      expect(receipts.rows[1]).toMatchObject({
        delivery_id: removalDelivery,
        expected_revision: '1',
        revision: '2',
        state: 'active',
        hash_matches: true,
      });
      expect(receipts.rows[1]!.observation.repositories.map((repo) => repo.id)).toEqual(['302']);
      expect(receipts.rows[2]).toMatchObject({
        delivery_id: restorationDelivery,
        expected_revision: '2',
        revision: '3',
        state: 'active',
        hash_matches: true,
      });
      expect(receipts.rows[2]!.observation.repositories.map((repo) => repo.id)).toEqual([
        '301',
        '302',
      ]);
    } finally {
      await fixture.close();
    }
  }, 60_000);
});
