import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startInstallationLifecycleFixture } from './support/installation-lifecycle-fixture.js';

const enabled =
  process.env['DB_TESTS_REQUIRED'] === '1' || process.env['CTR_FIXTURE_TESTS'] === '1';

const ORIGINAL_PREFIX = 'installation-org/';
const RENAMED_PREFIX = 'renamed-org/';

const ORIGINAL_REPOSITORIES = [
  {
    id: '301',
    ownerId: '42',
    fullName: `${ORIGINAL_PREFIX}alpha`,
    defaultBranch: 'main',
    archived: false,
  },
  {
    id: '302',
    ownerId: '42',
    fullName: `${ORIGINAL_PREFIX}beta`,
    defaultBranch: 'trunk',
    archived: true,
  },
  {
    id: '303',
    ownerId: '42',
    fullName: `${ORIGINAL_PREFIX}gamma`,
    defaultBranch: 'main',
    archived: false,
  },
] as const;

const renameRepositories = <T extends { fullName: string }>(repositories: readonly T[]) =>
  repositories.map((repository) => ({
    ...repository,
    fullName: repository.fullName.replace(ORIGINAL_PREFIX, RENAMED_PREFIX),
  }));

describe.skipIf(!enabled)(
  'target rename during repository scope reduction with restricted PostgreSQL login',
  () => {
    let fixture: Awaited<ReturnType<typeof startInstallationLifecycleFixture>>;

    beforeEach(async () => {
      fixture = await startInstallationLifecycleFixture();
    }, 30_000);

    afterEach(async () => {
      await fixture?.close();
    }, 30_000);

    async function addSecondAppBindings(repositoryIds: readonly string[]) {
      const plannerId = randomUUID();
      await fixture.admin.query(
        `INSERT INTO "${fixture.schema}".installations(id,tenant_id,organization_id,github_installation_id,app_slug,app_namespace,github_app_id)
         VALUES($1,$2,$3,101,'planner','planner',202)`,
        [plannerId, fixture.tenantId, fixture.organizationId],
      );
      await fixture.admin.query(
        `INSERT INTO "${fixture.schema}".repository_installation_bindings(tenant_id,repository_id,installation_id,organization_id,app_namespace,github_app_id)
         SELECT tenant_id,id,$1,organization_id,'planner',202
         FROM "${fixture.schema}".repositories
         WHERE tenant_id=$2 AND github_repo_id = ANY($3::bigint[])`,
        [plannerId, fixture.tenantId, repositoryIds],
      );
      return plannerId;
    }

    async function readBindings() {
      const result = await fixture.admin.query(
        `SELECT r.github_repo_id::text AS "repositoryId", r.full_name AS "fullName",
                r.default_branch AS "defaultBranch", r.archived,
                r.tenant_id AS "tenantId", r.organization_id AS "organizationId",
                b.app_namespace AS "appNamespace", b.github_app_id::text AS "githubAppId",
                b.installation_id AS "installationId"
         FROM "${fixture.schema}".repositories r
         JOIN "${fixture.schema}".repository_installation_bindings b
           ON b.tenant_id=r.tenant_id AND b.repository_id=r.id
         WHERE r.tenant_id=$1
         ORDER BY b.app_namespace, r.github_repo_id`,
        [fixture.tenantId],
      );
      return result.rows;
    }

    async function readReceipts() {
      const result = await fixture.admin.query(
        `SELECT delivery_id AS "deliveryId", expected_revision::text AS "expectedRevision",
                revision::text AS "revision", state,
                observation_sha256 AS "observationSha256", observation,
                created_at::text AS "createdAt"
         FROM "${fixture.schema}".installation_lifecycle_receipts
         WHERE tenant_id=$1 AND installation_id=$2
         ORDER BY revision`,
        [fixture.tenantId, fixture.installationId],
      );
      return result.rows;
    }

    it.each([
      {
        order: 'rename then remove',
        removedFullName: `${RENAMED_PREFIX}gamma`,
      },
      {
        order: 'remove then rename',
        removedFullName: `${ORIGINAL_PREFIX}gamma`,
      },
    ])(
      'preserves identities, scope, and receipts across $order and older-delivery replay',
      async ({ order, removedFullName }) => {
        const store = fixture.store();
        const initialBinding = await store.read();
        const first = await store.apply({
          deliveryId: randomUUID(),
          expectedRevision: initialBinding.revision,
          expectedBinding: initialBinding,
          observation: fixture.observation({ repositories: ORIGINAL_REPOSITORIES }),
        });
        expect(first).toEqual({ status: 'applied', revision: '1', state: 'active' });

        const plannerId = await addSecondAppBindings(['301', '302', '303']);
        const retainedOriginal = ORIGINAL_REPOSITORIES.slice(0, 2);
        const renamedAll = renameRepositories(ORIGINAL_REPOSITORIES);
        const renamedRetained = renameRepositories(retainedOriginal);

        const secondStepBinding = await store.read();
        const secondStepDelivery = randomUUID();
        const secondStepObservation = fixture.observation({
          repositories: order === 'rename then remove' ? renamedAll : retainedOriginal,
        });
        expect(
          await store.apply({
            deliveryId: secondStepDelivery,
            expectedRevision: secondStepBinding.revision,
            expectedBinding: secondStepBinding,
            observation: secondStepObservation,
          }),
        ).toEqual({ status: 'applied', revision: '2', state: 'active' });

        const thirdStepBinding = await store.read();
        const thirdStepDelivery = randomUUID();
        const thirdStepObservation = fixture.observation({
          repositories: renamedRetained,
        });
        expect(
          await store.apply({
            deliveryId: thirdStepDelivery,
            expectedRevision: thirdStepBinding.revision,
            expectedBinding: thirdStepBinding,
            observation: thirdStepObservation,
          }),
        ).toEqual({ status: 'applied', revision: '3', state: 'active' });

        const expectedBindings = [
          {
            repositoryId: '301',
            fullName: `${RENAMED_PREFIX}alpha`,
            defaultBranch: 'main',
            archived: false,
            tenantId: fixture.tenantId,
            organizationId: fixture.organizationId,
            appNamespace: 'planner',
            githubAppId: '202',
            installationId: plannerId,
          },
          {
            repositoryId: '302',
            fullName: `${RENAMED_PREFIX}beta`,
            defaultBranch: 'trunk',
            archived: true,
            tenantId: fixture.tenantId,
            organizationId: fixture.organizationId,
            appNamespace: 'planner',
            githubAppId: '202',
            installationId: plannerId,
          },
          {
            repositoryId: '303',
            fullName: removedFullName,
            defaultBranch: 'main',
            archived: false,
            tenantId: fixture.tenantId,
            organizationId: fixture.organizationId,
            appNamespace: 'planner',
            githubAppId: '202',
            installationId: plannerId,
          },
          {
            repositoryId: '301',
            fullName: `${RENAMED_PREFIX}alpha`,
            defaultBranch: 'main',
            archived: false,
            tenantId: fixture.tenantId,
            organizationId: fixture.organizationId,
            appNamespace: 'review',
            githubAppId: '201',
            installationId: fixture.installationId,
          },
          {
            repositoryId: '302',
            fullName: `${RENAMED_PREFIX}beta`,
            defaultBranch: 'trunk',
            archived: true,
            tenantId: fixture.tenantId,
            organizationId: fixture.organizationId,
            appNamespace: 'review',
            githubAppId: '201',
            installationId: fixture.installationId,
          },
        ];

        const bindingsBeforeReplay = await readBindings();
        const receiptsBeforeReplay = await readReceipts();
        expect(bindingsBeforeReplay).toEqual(expectedBindings);
        expect(receiptsBeforeReplay).toHaveLength(3);

        await store.close();
        const reopened = fixture.store();

        expect(
          await reopened.apply({
            deliveryId: secondStepDelivery,
            expectedRevision: secondStepBinding.revision,
            expectedBinding: secondStepBinding,
            observation: secondStepObservation,
          }),
        ).toEqual({ status: 'replayed', revision: '2', state: 'active' });

        expect((await reopened.read()).revision).toBe('3');
        expect(await readBindings()).toEqual(bindingsBeforeReplay);
        expect(await readReceipts()).toEqual(receiptsBeforeReplay);

        await expect(
          reopened.apply({
            deliveryId: randomUUID(),
            expectedRevision: initialBinding.revision,
            expectedBinding: initialBinding,
            observation: thirdStepObservation,
          }),
        ).rejects.toMatchObject({ reason: 'unavailable' });

        const currentBinding = await reopened.read();
        const changedOwner = renamedRetained.map((repository) => ({
          ...repository,
          ownerId: '43',
        }));
        expect(() =>
          reopened.apply({
            deliveryId: randomUUID(),
            expectedRevision: currentBinding.revision,
            expectedBinding: currentBinding,
            observation: fixture.observation({ repositories: changedOwner }),
          }),
        ).toThrow('Installation control database invalid_input');

        expect((await reopened.read()).revision).toBe('3');
        expect(await readBindings()).toEqual(bindingsBeforeReplay);
        expect(await readReceipts()).toEqual(receiptsBeforeReplay);
      },
    );
  },
);
