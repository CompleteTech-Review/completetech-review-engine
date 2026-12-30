import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startInstallationLifecycleFixture } from './support/installation-lifecycle-fixture.js';

const enabled =
  process.env['DB_TESTS_REQUIRED'] === '1' || process.env['CTR_FIXTURE_TESTS'] === '1';

describe.skipIf(!enabled)('installation target rename with restricted PostgreSQL login', () => {
  let fixture: Awaited<ReturnType<typeof startInstallationLifecycleFixture>>;

  beforeEach(async () => {
    fixture = await startInstallationLifecycleFixture();
  }, 30_000);

  afterEach(async () => {
    await fixture?.close();
  }, 30_000);

  it('renames multiple repository owner prefixes, replays stably, and rejects a changed owner ID', async () => {
    const store = fixture.store();
    const initialBinding = await store.read();
    const originalRepositories = [
      {
        id: '301',
        ownerId: '42',
        fullName: 'installation-org/alpha',
        defaultBranch: 'main',
        archived: false,
      },
      {
        id: '302',
        ownerId: '42',
        fullName: 'installation-org/beta',
        defaultBranch: 'trunk',
        archived: true,
      },
    ];
    const first = await store.apply({
      deliveryId: randomUUID(),
      expectedRevision: initialBinding.revision,
      expectedBinding: initialBinding,
      observation: fixture.observation({ repositories: originalRepositories }),
    });
    expect(first).toEqual({ status: 'applied', revision: '1', state: 'active' });

    const renamedRepositories = originalRepositories.map((repository) => ({
      ...repository,
      fullName: repository.fullName.replace('installation-org/', 'renamed-org/'),
    }));
    const renameBinding = await store.read();
    const renameObservation = fixture.observation({ repositories: renamedRepositories });
    const renameDelivery = randomUUID();
    expect(
      await store.apply({
        deliveryId: renameDelivery,
        expectedRevision: renameBinding.revision,
        expectedBinding: renameBinding,
        observation: renameObservation,
      }),
    ).toEqual({ status: 'applied', revision: '2', state: 'active' });

    const readRows = async () => {
      const result = await fixture.admin.query(
        `SELECT r.github_repo_id::text AS "repositoryId", r.full_name AS "fullName",
                r.tenant_id AS "tenantId", r.organization_id AS "organizationId",
                b.installation_id AS "installationId"
         FROM "${fixture.schema}".repositories r
         JOIN "${fixture.schema}".repository_installation_bindings b
           ON b.tenant_id=r.tenant_id AND b.repository_id=r.id
         WHERE b.app_namespace='review'
         ORDER BY r.github_repo_id`,
      );
      return result.rows;
    };
    const expectedRows = [
      {
        repositoryId: '301',
        fullName: 'renamed-org/alpha',
        tenantId: fixture.tenantId,
        organizationId: fixture.organizationId,
        installationId: fixture.installationId,
      },
      {
        repositoryId: '302',
        fullName: 'renamed-org/beta',
        tenantId: fixture.tenantId,
        organizationId: fixture.organizationId,
        installationId: fixture.installationId,
      },
    ];
    expect(await readRows()).toEqual(expectedRows);

    const renamedBinding = await store.read();
    expect(renamedBinding.revision).toBe('2');
    expect(
      await store.apply({
        deliveryId: renameDelivery,
        expectedRevision: renamedBinding.revision,
        expectedBinding: renamedBinding,
        observation: renameObservation,
      }),
    ).toEqual({ status: 'replayed', revision: '2', state: 'active' });
    expect(await readRows()).toEqual(expectedRows);
    expect((await store.read()).revision).toBe('2');

    const changedOwner = renamedRepositories.map((repository) => ({
      ...repository,
      ownerId: '43',
    }));
    const currentBinding = await store.read();
    expect(() =>
      store.apply({
        deliveryId: randomUUID(),
        expectedRevision: currentBinding.revision,
        expectedBinding: currentBinding,
        observation: fixture.observation({ repositories: changedOwner }),
      }),
    ).toThrow('Installation control database invalid_input');
    expect(await readRows()).toEqual(expectedRows);
    expect((await store.read()).revision).toBe('2');
  });
});
