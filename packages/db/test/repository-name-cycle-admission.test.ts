import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  openCommitSnapshotStore,
  type SnapshotAdmissionBinding,
} from '../src/commit-snapshot-store.js';
import { startInstallationLifecycleFixture } from './support/installation-lifecycle-fixture.js';

const enabled =
  process.env['DB_TESTS_REQUIRED'] === '1' || process.env['CTR_FIXTURE_TESTS'] === '1';

const historicalHead = 'a'.repeat(40);
const freshHead = 'd'.repeat(40);
const staleHead = 'e'.repeat(40);

interface RepositoryEntry {
  readonly id: string;
  readonly initialName: string;
  readonly rotatedName: string;
  readonly renamedName: string;
  readonly stalePairedId: string;
  readonly baseSha: string;
  readonly mergeBaseSha: string;
  readonly historicalDiff: string;
  readonly freshDiff: string;
}

const CYCLE: readonly RepositoryEntry[] = [
  {
    id: '301',
    initialName: 'installation-org/alpha',
    rotatedName: 'installation-org/beta',
    renamedName: 'installation-org/beta-renamed',
    stalePairedId: '303',
    baseSha: '1'.repeat(40),
    mergeBaseSha: '2'.repeat(40),
    historicalDiff: 'diff --git a/alpha.txt b/alpha.txt\n+alpha-301\n',
    freshDiff: 'diff --git a/beta-new.txt b/beta-new.txt\n+beta-301-fresh\n',
  },
  {
    id: '302',
    initialName: 'installation-org/beta',
    rotatedName: 'installation-org/gamma',
    renamedName: 'installation-org/gamma',
    stalePairedId: '301',
    baseSha: '3'.repeat(40),
    mergeBaseSha: '4'.repeat(40),
    historicalDiff: 'diff --git a/beta.txt b/beta.txt\n+beta-302\n',
    freshDiff: 'diff --git a/gamma-new.txt b/gamma-new.txt\n+gamma-302-fresh\n',
  },
  {
    id: '303',
    initialName: 'installation-org/gamma',
    rotatedName: 'installation-org/alpha',
    renamedName: 'installation-org/alpha',
    stalePairedId: '302',
    baseSha: '5'.repeat(40),
    mergeBaseSha: '6'.repeat(40),
    historicalDiff: 'diff --git a/gamma.txt b/gamma.txt\n+gamma-303\n',
    freshDiff: 'diff --git a/alpha-new.txt b/alpha-new.txt\n+alpha-303-fresh\n',
  },
];

function splitFullName(fullName: string): [string, string] {
  const parts = fullName.split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error(`Invalid repository fullName: ${fullName}`);
  }
  return [parts[0], parts[1]];
}

function captureFor(input: {
  githubRepositoryId: string;
  fullName: string;
  headSha: string;
  baseSha: string;
  mergeBaseSha: string;
  diff: string;
}) {
  const [owner, repo] = splitFullName(input.fullName);
  const capture = {
    schemaVersion: 1 as const,
    app: 'review' as const,
    installationId: 101,
    repositoryId: Number(input.githubRepositoryId),
    owner,
    repo,
    pullNumber: 7,
    headSha: input.headSha,
    baseSha: input.baseSha,
    mergeBaseSha: input.mergeBaseSha,
    files: [],
    diff: input.diff,
  };
  const document = JSON.stringify(capture);
  return {
    snapshot: {
      ...capture,
      contentHash: createHash('sha256').update(document).digest('hex'),
    },
    document,
  };
}

describe.skipIf(!enabled)('repository name cycle rotation and admission gates', () => {
  it('rotates three occupied names across three numeric IDs without corrupting identities or captures', async () => {
    const fixture = await startInstallationLifecycleFixture();
    const control = fixture.store();
    const admission = openCommitSnapshotStore(fixture.tenantDatabase);

    const readRepositories = async () =>
      (
        await fixture.admin.query<{
          id: string;
          github_repo_id: string;
          full_name: string;
        }>(
          `SELECT id,github_repo_id::text,full_name FROM "${fixture.schema}".repositories WHERE tenant_id=$1 ORDER BY github_repo_id`,
          [fixture.tenantId],
        )
      ).rows;

    const readBindings = async () =>
      (
        await fixture.admin.query<{
          repository_id: string;
          installation_id: string;
          organization_id: string;
          app_namespace: string;
          github_app_id: string;
        }>(
          `SELECT repository_id,installation_id,organization_id,app_namespace,github_app_id::text FROM "${fixture.schema}".repository_installation_bindings WHERE tenant_id=$1 ORDER BY repository_id`,
          [fixture.tenantId],
        )
      ).rows;

    const readSnapshots = async (headSha?: string) =>
      (
        await fixture.admin.query<{
          id: string;
          repository_id: string;
          head_sha: string;
          diff: string;
          capture_document: string | null;
          capture_content_hash: string | null;
          capture_installation_id: string | null;
          capture_github_app_id: string | null;
        }>(
          headSha
            ? `SELECT id,repository_id,head_sha,diff,capture_document,capture_content_hash,capture_installation_id,capture_github_app_id::text FROM "${fixture.schema}".commit_snapshots WHERE tenant_id=$1 AND head_sha=$2 ORDER BY repository_id`
            : `SELECT id,repository_id,head_sha,diff,capture_document,capture_content_hash,capture_installation_id,capture_github_app_id::text FROM "${fixture.schema}".commit_snapshots WHERE tenant_id=$1 ORDER BY repository_id,head_sha`,
          headSha ? [fixture.tenantId, headSha] : [fixture.tenantId],
        )
      ).rows;

    const readPullRequests = async () =>
      (
        await fixture.admin.query<{
          id: string;
          repository_id: string;
          github_pr_number: number;
        }>(
          `SELECT id,repository_id,github_pr_number FROM "${fixture.schema}".pull_requests WHERE tenant_id=$1 ORDER BY repository_id,github_pr_number`,
          [fixture.tenantId],
        )
      ).rows;

    const readRuns = async () =>
      (
        await fixture.admin.query<{
          id: string;
          repository_id: string;
          commit_snapshot_id: string;
          head_sha: string;
        }>(
          `SELECT id,repository_id,commit_snapshot_id,head_sha FROM "${fixture.schema}".review_runs WHERE tenant_id=$1 ORDER BY repository_id,head_sha`,
          [fixture.tenantId],
        )
      ).rows;

    const readReceiptCount = async () =>
      (
        await fixture.admin.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM "${fixture.schema}".installation_lifecycle_receipts`,
        )
      ).rows[0]?.count;

    const admit = (input: {
      repositoryId: string;
      githubId: string;
      fullName: string;
      headSha: string;
      baseSha: string;
      mergeBaseSha: string;
      diff: string;
      onBinding?: (binding: SnapshotAdmissionBinding) => void;
    }) => {
      const { snapshot } = captureFor({
        githubRepositoryId: input.githubId,
        fullName: input.fullName,
        headSha: input.headSha,
        baseSha: input.baseSha,
        mergeBaseSha: input.mergeBaseSha,
        diff: input.diff,
      });
      return admission.admit(
        {
          tenantId: fixture.tenantId,
          repositoryId: input.repositoryId,
          app: 'review',
          pullNumber: 7,
          expectedHeadSha: input.headSha,
        },
        async (binding) => {
          input.onBinding?.(binding);
          return {
            snapshot,
            pullRequest: {
              title: 'Repository name cycle admission fixture',
              authorLogin: 'fixture-author',
              baseRef: 'main',
              headRef: 'topic',
              state: 'open',
            },
          };
        },
      );
    };

    try {
      const initial = await control.read();
      const initialObservation = fixture.observation({
        repositories: CYCLE.map((entry) => ({
          id: entry.id,
          ownerId: '42',
          fullName: entry.initialName,
          defaultBranch: 'main',
          archived: false,
        })),
      });
      expect(
        await control.apply({
          deliveryId: randomUUID(),
          expectedRevision: initial.revision,
          expectedBinding: initial,
          observation: initialObservation,
        }),
      ).toEqual({ status: 'applied', revision: '1', state: 'active' });

      const initialRepos = await readRepositories();
      const initialBindings = await readBindings();
      expect(initialRepos.map((row) => [row.github_repo_id, row.full_name])).toEqual(
        CYCLE.map((entry) => [entry.id, entry.initialName]),
      );
      const repoIdByGithubId = new Map(initialRepos.map((row) => [row.github_repo_id, row.id]));

      // Seed distinct immutable captures for the same PR number and head under each identity.
      const expectedHistoricalDocuments = new Map<string, string>();
      for (const entry of CYCLE) {
        const repositoryId = repoIdByGithubId.get(entry.id)!;
        const { document } = captureFor({
          githubRepositoryId: entry.id,
          fullName: entry.initialName,
          headSha: historicalHead,
          baseSha: entry.baseSha,
          mergeBaseSha: entry.mergeBaseSha,
          diff: entry.historicalDiff,
        });
        expectedHistoricalDocuments.set(repositoryId, document);
        const receipt = await admit({
          repositoryId,
          githubId: entry.id,
          fullName: entry.initialName,
          headSha: historicalHead,
          baseSha: entry.baseSha,
          mergeBaseSha: entry.mergeBaseSha,
          diff: entry.historicalDiff,
        });
        expect(receipt).toMatchObject({
          tenantId: fixture.tenantId,
          repository: entry.initialName,
          pullNumber: 7,
          headSha: historicalHead,
          replayed: false,
        });
      }
      const historicalSnapshotsBefore = await readSnapshots(historicalHead);
      expect(historicalSnapshotsBefore).toHaveLength(3);
      expect(new Set(historicalSnapshotsBefore.map((row) => row.capture_content_hash)).size).toBe(
        3,
      );
      expect(new Set(historicalSnapshotsBefore.map((row) => row.diff)).size).toBe(3);

      // Apply the 3-cycle rotation in a single installation observation.
      const beforeRotation = await control.read();
      const rotationDelivery = randomUUID();
      const rotationObservation = fixture.observation({
        repositories: CYCLE.map((entry) => ({
          id: entry.id,
          ownerId: '42',
          fullName: entry.rotatedName,
          defaultBranch: 'main',
          archived: false,
        })),
      });
      expect(
        await control.apply({
          deliveryId: rotationDelivery,
          expectedRevision: beforeRotation.revision,
          expectedBinding: beforeRotation,
          observation: rotationObservation,
        }),
      ).toEqual({ status: 'applied', revision: '2', state: 'active' });

      // Read back repository UUIDs, installation bindings and historical capture bytes.
      const rotatedRepos = await readRepositories();
      expect(rotatedRepos).toEqual(
        CYCLE.map((entry) => ({
          id: repoIdByGithubId.get(entry.id)!,
          github_repo_id: entry.id,
          full_name: entry.rotatedName,
        })),
      );
      expect(await readBindings()).toEqual(initialBindings);
      const historicalSnapshotsAfter = await readSnapshots(historicalHead);
      expect(historicalSnapshotsAfter).toEqual(historicalSnapshotsBefore);
      for (const row of historicalSnapshotsAfter) {
        expect(row.capture_document).toBe(expectedHistoricalDocuments.get(row.repository_id));
      }

      // Admit a fresh head using the rotated names and verify acquisition receives the right numeric identity.
      const repoIdByRotatedName = new Map(
        rotatedRepos.map((row) => [row.full_name, row.id] as const),
      );
      for (const entry of CYCLE) {
        const repositoryId = repoIdByRotatedName.get(entry.rotatedName)!;
        expect(repositoryId).toBe(repoIdByGithubId.get(entry.id));
        const [expectedOwner, expectedRepo] = splitFullName(entry.rotatedName);
        let observedBinding: SnapshotAdmissionBinding | undefined;
        const receipt = await admit({
          repositoryId,
          githubId: entry.id,
          fullName: entry.rotatedName,
          headSha: freshHead,
          baseSha: entry.baseSha,
          mergeBaseSha: entry.mergeBaseSha,
          diff: entry.freshDiff,
          onBinding: (binding) => {
            observedBinding = binding;
          },
        });
        expect(observedBinding).toEqual({
          app: 'review',
          installationId: 101,
          repositoryId: Number(entry.id),
          githubAppId: 201,
          owner: expectedOwner,
          repo: expectedRepo,
        });
        expect(receipt).toMatchObject({
          tenantId: fixture.tenantId,
          repository: entry.rotatedName,
          pullNumber: 7,
          headSha: freshHead,
          replayed: false,
        });
      }

      // Reject stale name and numeric ID pairings without changing any prior rows.
      const reposBeforeStale = await readRepositories();
      const bindingsBeforeStale = await readBindings();
      const pullRequestsBeforeStale = await readPullRequests();
      const snapshotsBeforeStale = await readSnapshots();
      const runsBeforeStale = await readRuns();

      for (const entry of CYCLE) {
        const repositoryId = repoIdByGithubId.get(entry.id)!;
        // Stale name paired with current numeric ID.
        await expect(
          admit({
            repositoryId,
            githubId: entry.id,
            fullName: entry.initialName,
            headSha: staleHead,
            baseSha: entry.baseSha,
            mergeBaseSha: entry.mergeBaseSha,
            diff: entry.freshDiff,
          }),
        ).rejects.toMatchObject({
          name: 'SnapshotAdmissionError',
          reason: 'invalid_input',
        });
        // Current name paired with stale numeric ID.
        await expect(
          admit({
            repositoryId,
            githubId: entry.stalePairedId,
            fullName: entry.rotatedName,
            headSha: staleHead,
            baseSha: entry.baseSha,
            mergeBaseSha: entry.mergeBaseSha,
            diff: entry.freshDiff,
          }),
        ).rejects.toMatchObject({
          name: 'SnapshotAdmissionError',
          reason: 'invalid_input',
        });
      }

      expect(await readRepositories()).toEqual(reposBeforeStale);
      expect(await readBindings()).toEqual(bindingsBeforeStale);
      expect(await readPullRequests()).toEqual(pullRequestsBeforeStale);
      expect(await readSnapshots()).toEqual(snapshotsBeforeStale);
      expect(await readRuns()).toEqual(runsBeforeStale);

      // Apply a subsequent rename, then replay the rotation delivery and verify the latest binding survives.
      const beforeRename = await control.read();
      const renameObservation = fixture.observation({
        repositories: CYCLE.map((entry) => ({
          id: entry.id,
          ownerId: '42',
          fullName: entry.renamedName,
          defaultBranch: 'main',
          archived: false,
        })),
      });
      expect(
        await control.apply({
          deliveryId: randomUUID(),
          expectedRevision: beforeRename.revision,
          expectedBinding: beforeRename,
          observation: renameObservation,
        }),
      ).toEqual({ status: 'applied', revision: '3', state: 'active' });

      const bindingAfterRename = await control.read();
      const reposAfterRename = await readRepositories();
      const bindingsAfterRename = await readBindings();
      const receiptsBeforeReplay = await readReceiptCount();
      expect(reposAfterRename).toEqual(
        CYCLE.map((entry) => ({
          id: repoIdByGithubId.get(entry.id)!,
          github_repo_id: entry.id,
          full_name: entry.renamedName,
        })),
      );

      expect(
        await control.apply({
          deliveryId: rotationDelivery,
          expectedRevision: bindingAfterRename.revision,
          expectedBinding: bindingAfterRename,
          observation: rotationObservation,
        }),
      ).toEqual({ status: 'replayed', revision: '2', state: 'active' });

      expect(await control.read()).toEqual(bindingAfterRename);
      expect(await readRepositories()).toEqual(reposAfterRename);
      expect(await readBindings()).toEqual(bindingsAfterRename);
      expect(await readReceiptCount()).toBe(receiptsBeforeReplay);

      // Preserve existing delivery conflict rule when reusing rotationDelivery with a different observation.
      await expect(
        control.apply({
          deliveryId: rotationDelivery,
          expectedRevision: bindingAfterRename.revision,
          expectedBinding: bindingAfterRename,
          observation: renameObservation,
        }),
      ).rejects.toMatchObject({
        name: 'InstallationControlDatabaseError',
        reason: 'unavailable',
      });
      expect(await control.read()).toEqual(bindingAfterRename);
      expect(await readRepositories()).toEqual(reposAfterRename);
      expect(await readBindings()).toEqual(bindingsAfterRename);
      expect(await readReceiptCount()).toBe(receiptsBeforeReplay);
    } finally {
      await fixture.close();
    }
  }, 60_000);
});
