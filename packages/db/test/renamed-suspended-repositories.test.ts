import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openCommitSnapshotStore } from '../src/commit-snapshot-store.js';
import { startInstallationLifecycleFixture } from './support/installation-lifecycle-fixture.js';

const enabled =
  process.env['DB_TESTS_REQUIRED'] === '1' || process.env['CTR_FIXTURE_TESTS'] === '1';
const head = 'a'.repeat(40);

const originalRepositories = [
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
    fullName: 'installation-org/sibling',
    defaultBranch: 'main',
    archived: false,
  },
] as const;

describe.skipIf(!enabled)('renamed repository after installation suspension', () => {
  it('keeps numeric identity, routes only current scope, and replays historical receipts', async () => {
    const fixture = await startInstallationLifecycleFixture();
    try {
      const control = fixture.store();
      const admission = openCommitSnapshotStore(fixture.tenantDatabase);
      const initial = await control.read();
      const originalDeliveryId = randomUUID();
      expect(
        await control.apply({
          deliveryId: originalDeliveryId,
          expectedRevision: initial.revision,
          expectedBinding: initial,
          observation: fixture.observation({ repositories: [...originalRepositories] }),
        }),
      ).toEqual({ status: 'applied', revision: '1', state: 'active' });

      const rows = await fixture.admin.query<{ id: string; github_repo_id: string }>(
        `SELECT id,github_repo_id::text FROM "${fixture.schema}".repositories WHERE tenant_id=$1 ORDER BY github_repo_id`,
        [fixture.tenantId],
      );
      const repositoryIds = new Map(rows.rows.map((row) => [row.github_repo_id, row.id]));
      const retainedId = repositoryIds.get('301');
      const siblingId = repositoryIds.get('302');
      expect(retainedId).toBeTruthy();
      expect(siblingId).toBeTruthy();

      const suspendedBinding = await control.read();
      const suspension = {
        deliveryId: randomUUID(),
        expectedRevision: suspendedBinding.revision,
        expectedBinding: suspendedBinding,
        observation: fixture.observation({
          state: 'suspended' as const,
          suspendedAt: '2026-11-13T12:00:00.000Z',
          repositories: [],
        }),
      };
      expect(await control.apply(suspension)).toEqual({
        status: 'applied',
        revision: '2',
        state: 'suspended',
      });

      const resumingBinding = await control.read();
      const resumedObservation = fixture.observation({
        repositories: [
          {
            ...originalRepositories[0],
            fullName: 'installation-org/renamed-example',
          },
        ],
      });
      const resume = {
        deliveryId: randomUUID(),
        expectedRevision: resumingBinding.revision,
        expectedBinding: resumingBinding,
        observation: resumedObservation,
      };
      expect(await control.apply(resume)).toEqual({
        status: 'applied',
        revision: '3',
        state: 'active',
      });

      const capture = (pullNumber: number) =>
        admission.admit(
          {
            tenantId: fixture.tenantId,
            repositoryId: pullNumber === 8 ? retainedId! : siblingId!,
            app: 'review',
            pullNumber,
            expectedHeadSha: head,
          },
          async (binding) => {
            const snapshot = {
              schemaVersion: 1 as const,
              app: 'review' as const,
              installationId: binding.installationId,
              repositoryId: binding.repositoryId,
              owner: binding.owner,
              repo: binding.repo,
              pullNumber,
              headSha: head,
              baseSha: 'b'.repeat(40),
              mergeBaseSha: 'c'.repeat(40),
              files: [],
              diff: '',
            };
            return {
              snapshot: {
                ...snapshot,
                contentHash: createHash('sha256').update(JSON.stringify(snapshot)).digest('hex'),
              },
              pullRequest: {
                title: 'Rename during suspension fixture',
                authorLogin: 'fixture-author',
                baseRef: 'main',
                headRef: `topic-${pullNumber}`,
                state: 'open',
              },
            };
          },
        );

      const freshCapture = await capture(8);
      expect(freshCapture).toMatchObject({
        repository: 'installation-org/renamed-example',
        pullRequestNumber: 8,
      });
      await expect(capture(9)).rejects.toMatchObject({ reason: 'missing_binding' });

      expect(
        await control.apply({
          deliveryId: originalDeliveryId,
          expectedRevision: initial.revision,
          expectedBinding: initial,
          observation: fixture.observation({ repositories: [...originalRepositories] }),
        }),
      ).toEqual({ status: 'replayed', revision: '1', state: 'active' });
      expect(await control.apply(suspension)).toEqual({
        status: 'replayed',
        revision: '2',
        state: 'suspended',
      });
      expect(await control.read()).toMatchObject({ revision: '3', state: 'active' });

      const current = await fixture.admin.query<{
        id: string;
        github_repo_id: string;
        full_name: string;
        review_binding: boolean;
      }>(
        `SELECT r.id,r.github_repo_id::text,r.full_name,
                EXISTS(SELECT 1 FROM "${fixture.schema}".repository_installation_bindings b
                       WHERE b.tenant_id=r.tenant_id AND b.repository_id=r.id
                         AND b.installation_id=$2 AND b.app_namespace='review') AS review_binding
         FROM "${fixture.schema}".repositories r WHERE r.tenant_id=$1 ORDER BY r.github_repo_id`,
        [fixture.tenantId, fixture.installationId],
      );
      expect(current.rows).toEqual([
        {
          id: retainedId,
          github_repo_id: '301',
          full_name: 'installation-org/renamed-example',
          review_binding: true,
        },
        {
          id: siblingId,
          github_repo_id: '302',
          full_name: 'installation-org/sibling',
          review_binding: false,
        },
      ]);

      const receipts = await fixture.admin.query<{
        delivery_id: string;
        expected_revision: string;
        revision: string;
        state: string;
      }>(
        `SELECT delivery_id,expected_revision::text,revision::text,state
         FROM "${fixture.schema}".installation_lifecycle_receipts
         WHERE tenant_id=$1 AND installation_id=$2 ORDER BY revision`,
        [fixture.tenantId, fixture.installationId],
      );
      expect(receipts.rows).toEqual([
        {
          delivery_id: originalDeliveryId,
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
          delivery_id: resume.deliveryId,
          expected_revision: '2',
          revision: '3',
          state: 'active',
        },
      ]);
    } finally {
      await fixture.close();
    }
  }, 60_000);
});
