import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  openInstallationControlDatabase,
  type InstallationControlDatabase,
} from '../src/installation-lifecycle.js';
import { startInstallationLifecycleFixture } from './support/installation-lifecycle-fixture.js';

const enabled =
  process.env['DB_TESTS_REQUIRED'] === '1' || process.env['CTR_FIXTURE_TESTS'] === '1';

const initialRepositories = [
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
] as const;

const caseChangedArchivedOnly = [
  {
    id: '302',
    ownerId: '42',
    fullName: 'Installation-Org/beta',
    defaultBranch: 'trunk',
    archived: true,
  },
] as const;

const caseChangedRestored = [
  {
    id: '301',
    ownerId: '42',
    fullName: 'Installation-Org/alpha',
    defaultBranch: 'main',
    archived: false,
  },
  {
    id: '302',
    ownerId: '42',
    fullName: 'Installation-Org/beta',
    defaultBranch: 'trunk',
    archived: true,
  },
] as const;

describe.skipIf(!enabled)('installation owner login case change and scope reduction replay', () => {
  let fixture: Awaited<ReturnType<typeof startInstallationLifecycleFixture>>;
  let otherOwnerControl: InstallationControlDatabase | undefined;

  beforeEach(async () => {
    fixture = await startInstallationLifecycleFixture();
  }, 30_000);

  afterEach(async () => {
    await otherOwnerControl?.close();
    otherOwnerControl = undefined;
    await fixture?.close();
  }, 30_000);

  it('preserves identity, bindings, and scope audit rows across case change, restoration, replay, and distinct numeric owners', async () => {
    const store = fixture.store();

    const readRepositories = async (tenantId: string) => {
      const result = await fixture.admin.query<{
        id: string;
        githubRepoId: string;
        ownerPrefix: string;
        fullName: string;
        defaultBranch: string;
        archived: boolean;
        tenantId: string;
        organizationId: string;
        installationId: string;
        reviewBinding: boolean;
      }>(
        `SELECT r.id,
                  r.github_repo_id::text AS "githubRepoId",
                  split_part(r.full_name, '/', 1) AS "ownerPrefix",
                  r.full_name AS "fullName",
                  r.default_branch AS "defaultBranch",
                  r.archived,
                  r.tenant_id AS "tenantId",
                  r.organization_id AS "organizationId",
                  r.installation_id AS "installationId",
                  EXISTS(
                    SELECT 1
                    FROM "${fixture.schema}".repository_installation_bindings b
                    WHERE b.tenant_id = r.tenant_id
                      AND b.repository_id = r.id
                      AND b.installation_id = r.installation_id
                      AND b.app_namespace = 'review'
                  ) AS "reviewBinding"
           FROM "${fixture.schema}".repositories r
           WHERE r.tenant_id = $1
           ORDER BY r.github_repo_id`,
        [tenantId],
      );
      return result.rows;
    };

    const readActiveBindings = async (tenantId: string, installationId: string) => {
      const result = await fixture.admin.query<{
        repositoryId: string;
        githubRepoId: string;
        fullName: string;
        organizationId: string;
        installationId: string;
        appNamespace: string;
      }>(
        `SELECT b.repository_id AS "repositoryId",
                  r.github_repo_id::text AS "githubRepoId",
                  r.full_name AS "fullName",
                  b.organization_id AS "organizationId",
                  b.installation_id AS "installationId",
                  b.app_namespace AS "appNamespace"
           FROM "${fixture.schema}".repository_installation_bindings b
           JOIN "${fixture.schema}".repositories r
             ON r.tenant_id = b.tenant_id AND r.id = b.repository_id
           WHERE b.tenant_id = $1 AND b.installation_id = $2
           ORDER BY r.github_repo_id`,
        [tenantId, installationId],
      );
      return result.rows;
    };

    const readAuditRows = async (tenantId: string, installationId: string) => {
      const result = await fixture.admin.query<{
        deliveryId: string;
        expectedRevision: string;
        revision: string;
        state: string;
        observationSha256: string;
        observation: unknown;
      }>(
        `SELECT delivery_id AS "deliveryId",
                  expected_revision::text AS "expectedRevision",
                  revision::text AS "revision",
                  state,
                  observation_sha256 AS "observationSha256",
                  observation
           FROM "${fixture.schema}".installation_lifecycle_receipts
           WHERE tenant_id = $1 AND installation_id = $2
           ORDER BY revision`,
        [tenantId, installationId],
      );
      return result.rows;
    };

    // 1. Seed initial active observation with two stable numeric repository IDs,
    // including an archived sibling (302).
    const initialBinding = await store.read();
    const initialDeliveryId = randomUUID();
    const initialObservation = fixture.observation({ repositories: [...initialRepositories] });
    expect(
      await store.apply({
        deliveryId: initialDeliveryId,
        expectedRevision: initialBinding.revision,
        expectedBinding: initialBinding,
        observation: initialObservation,
      }),
    ).toEqual({ status: 'applied', revision: '1', state: 'active' });

    const seededRepositories = await readRepositories(fixture.tenantId);
    expect(seededRepositories).toMatchObject([
      {
        githubRepoId: '301',
        ownerPrefix: 'installation-org',
        fullName: 'installation-org/alpha',
        defaultBranch: 'main',
        archived: false,
        tenantId: fixture.tenantId,
        organizationId: fixture.organizationId,
        installationId: fixture.installationId,
        reviewBinding: true,
      },
      {
        githubRepoId: '302',
        ownerPrefix: 'installation-org',
        fullName: 'installation-org/beta',
        defaultBranch: 'trunk',
        archived: true,
        tenantId: fixture.tenantId,
        organizationId: fixture.organizationId,
        installationId: fixture.installationId,
        reviewBinding: true,
      },
    ]);
    const alphaId = seededRepositories[0]!.id;
    const betaId = seededRepositories[1]!.id;

    // 2. Owner login spelling changes only in case while repository 301 leaves scope.
    const beforeReduction = await store.read();
    const reductionDeliveryId = randomUUID();
    const reductionObservation = fixture.observation({
      repositories: [...caseChangedArchivedOnly],
    });
    const reductionInput = {
      deliveryId: reductionDeliveryId,
      expectedRevision: beforeReduction.revision,
      expectedBinding: beforeReduction,
      observation: reductionObservation,
    };
    expect(await store.apply(reductionInput)).toEqual({
      status: 'applied',
      revision: '2',
      state: 'active',
    });

    // Read back owner prefixes, active bindings, and scope audit rows.
    // Repository full names retain the observed spelling verbatim (no lowercasing).
    // The organizations.login column is outside the lifecycle observation contract.
    const orgRowAfterReduction = await fixture.admin.query<{
      githubOrgId: string;
      login: string;
    }>(
      `SELECT github_org_id::text AS "githubOrgId", login
         FROM "${fixture.schema}".organizations
         WHERE tenant_id = $1 AND id = $2`,
      [fixture.tenantId, fixture.organizationId],
    );
    expect(orgRowAfterReduction.rows).toEqual([{ githubOrgId: '42', login: 'installation-org' }]);

    expect(await readRepositories(fixture.tenantId)).toEqual([
      {
        id: alphaId,
        githubRepoId: '301',
        ownerPrefix: 'installation-org',
        fullName: 'installation-org/alpha',
        defaultBranch: 'main',
        archived: false,
        tenantId: fixture.tenantId,
        organizationId: fixture.organizationId,
        installationId: fixture.installationId,
        reviewBinding: false,
      },
      {
        id: betaId,
        githubRepoId: '302',
        ownerPrefix: 'Installation-Org',
        fullName: 'Installation-Org/beta',
        defaultBranch: 'trunk',
        archived: true,
        tenantId: fixture.tenantId,
        organizationId: fixture.organizationId,
        installationId: fixture.installationId,
        reviewBinding: true,
      },
    ]);

    expect(await readActiveBindings(fixture.tenantId, fixture.installationId)).toEqual([
      {
        repositoryId: betaId,
        githubRepoId: '302',
        fullName: 'Installation-Org/beta',
        organizationId: fixture.organizationId,
        installationId: fixture.installationId,
        appNamespace: 'review',
      },
    ]);

    const auditAfterReduction = await readAuditRows(fixture.tenantId, fixture.installationId);
    expect(auditAfterReduction).toHaveLength(2);
    expect(auditAfterReduction[0]).toMatchObject({
      deliveryId: initialDeliveryId,
      expectedRevision: '0',
      revision: '1',
      state: 'active',
      observation: initialObservation,
    });
    expect(auditAfterReduction[1]).toMatchObject({
      deliveryId: reductionDeliveryId,
      expectedRevision: '1',
      revision: '2',
      state: 'active',
      observation: reductionObservation,
    });
    expect(auditAfterReduction[0]!.observationSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(auditAfterReduction[1]!.observationSha256).toMatch(/^[a-f0-9]{64}$/);

    // 3. Restore the missing repository (301) under the current owner spelling.
    const beforeRestore = await store.read();
    const restoreDeliveryId = randomUUID();
    const restoreObservation = fixture.observation({
      repositories: [...caseChangedRestored],
    });
    expect(
      await store.apply({
        deliveryId: restoreDeliveryId,
        expectedRevision: beforeRestore.revision,
        expectedBinding: beforeRestore,
        observation: restoreObservation,
      }),
    ).toEqual({ status: 'applied', revision: '3', state: 'active' });

    const expectedRestoredRepositories = [
      {
        id: alphaId,
        githubRepoId: '301',
        ownerPrefix: 'Installation-Org',
        fullName: 'Installation-Org/alpha',
        defaultBranch: 'main',
        archived: false,
        tenantId: fixture.tenantId,
        organizationId: fixture.organizationId,
        installationId: fixture.installationId,
        reviewBinding: true,
      },
      {
        id: betaId,
        githubRepoId: '302',
        ownerPrefix: 'Installation-Org',
        fullName: 'Installation-Org/beta',
        defaultBranch: 'trunk',
        archived: true,
        tenantId: fixture.tenantId,
        organizationId: fixture.organizationId,
        installationId: fixture.installationId,
        reviewBinding: true,
      },
    ];
    const expectedRestoredBindings = [
      {
        repositoryId: alphaId,
        githubRepoId: '301',
        fullName: 'Installation-Org/alpha',
        organizationId: fixture.organizationId,
        installationId: fixture.installationId,
        appNamespace: 'review',
      },
      {
        repositoryId: betaId,
        githubRepoId: '302',
        fullName: 'Installation-Org/beta',
        organizationId: fixture.organizationId,
        installationId: fixture.installationId,
        appNamespace: 'review',
      },
    ];

    expect(await readRepositories(fixture.tenantId)).toEqual(expectedRestoredRepositories);
    expect(await readActiveBindings(fixture.tenantId, fixture.installationId)).toEqual(
      expectedRestoredBindings,
    );

    const auditBeforeReplay = await readAuditRows(fixture.tenantId, fixture.installationId);
    expect(auditBeforeReplay).toHaveLength(3);
    expect(auditBeforeReplay[2]).toMatchObject({
      deliveryId: restoreDeliveryId,
      expectedRevision: '2',
      revision: '3',
      state: 'active',
      observation: restoreObservation,
    });
    expect(auditBeforeReplay[2]!.observationSha256).toMatch(/^[a-f0-9]{64}$/);

    // 4. Redeliver the original scope reduction both with its original expected
    // revision and with the post-restoration revision. Replay must report the
    // historical revision 2 without undoing restoration, duplicating audit rows,
    // or creating a second repository identity.
    expect(await store.apply(reductionInput)).toEqual({
      status: 'replayed',
      revision: '2',
      state: 'active',
    });
    const currentAfterRestore = await store.read();
    expect(currentAfterRestore).toMatchObject({ revision: '3', state: 'active' });
    expect(
      await store.apply({
        deliveryId: reductionDeliveryId,
        expectedRevision: currentAfterRestore.revision,
        expectedBinding: currentAfterRestore,
        observation: reductionObservation,
      }),
    ).toEqual({
      status: 'replayed',
      revision: '2',
      state: 'active',
    });

    expect((await store.read()).revision).toBe('3');
    expect(await readRepositories(fixture.tenantId)).toEqual(expectedRestoredRepositories);
    expect(await readActiveBindings(fixture.tenantId, fixture.installationId)).toEqual(
      expectedRestoredBindings,
    );
    expect(await readAuditRows(fixture.tenantId, fixture.installationId)).toEqual(
      auditBeforeReplay,
    );

    // 5. Reject a genuinely different numeric owner on the existing binding even
    // when repository names compare equal case-insensitively.
    expect(() =>
      store.apply({
        deliveryId: randomUUID(),
        expectedRevision: currentAfterRestore.revision,
        expectedBinding: currentAfterRestore,
        observation: fixture.observation({
          accountId: '42',
          repositories: caseChangedRestored.map((repository) => ({
            ...repository,
            ownerId: '43',
          })),
        }),
      }),
    ).toThrow('Installation control database invalid_input');

    await expect(
      store.apply({
        deliveryId: randomUUID(),
        expectedRevision: currentAfterRestore.revision,
        expectedBinding: currentAfterRestore,
        observation: fixture.observation({
          accountId: '43',
          repositories: caseChangedRestored.map((repository) => ({
            ...repository,
            ownerId: '43',
          })),
        }),
      }),
    ).rejects.toMatchObject({ reason: 'unavailable' });

    expect((await store.read()).revision).toBe('3');
    expect(await readRepositories(fixture.tenantId)).toEqual(expectedRestoredRepositories);
    expect(await readActiveBindings(fixture.tenantId, fixture.installationId)).toEqual(
      expectedRestoredBindings,
    );
    expect(await readAuditRows(fixture.tenantId, fixture.installationId)).toEqual(
      auditBeforeReplay,
    );

    // 6. Provision a genuinely different numeric owner (43) in the second tenant
    // whose login and repository full name compare equal to tenant A's owner (42).
    // Both owners and their repositories must remain completely distinct.
    const otherOrganizationId = randomUUID();
    const otherInstallationId = randomUUID();
    const otherRole = 'installation_control_b';
    const otherPassword = randomUUID();
    await fixture.admin.query(
      `INSERT INTO "${fixture.schema}".organizations(id,tenant_id,github_org_id,login) VALUES($1,$2,43,'installation-org')`,
      [otherOrganizationId, fixture.otherTenantId],
    );
    await fixture.admin.query(
      `INSERT INTO "${fixture.schema}".installations(id,tenant_id,organization_id,github_installation_id,app_slug,app_namespace,github_app_id) VALUES($1,$2,$3,102,'review','review',201)`,
      [otherInstallationId, fixture.otherTenantId, otherOrganizationId],
    );
    await fixture.admin.query(`CREATE ROLE ${otherRole} LOGIN PASSWORD '${otherPassword}'`);
    await fixture.admin.query(`GRANT USAGE ON SCHEMA "${fixture.schema}" TO ${otherRole}`);
    await fixture.admin.query(
      `GRANT EXECUTE ON FUNCTION "${fixture.schema}".installation_lifecycle_read(text),"${fixture.schema}".installation_lifecycle_apply(text,uuid,bigint,jsonb,jsonb) TO ${otherRole}`,
    );
    await fixture.owner.query(
      `INSERT INTO "${fixture.schema}".installation_control_grants(role_oid,role_name,routing_tenant,organization_id,installation_id,app_namespace,github_app_id) SELECT oid,rolname,$1,$2,$3,'review',201 FROM pg_roles WHERE rolname=$4`,
      [fixture.otherTenantId, otherOrganizationId, otherInstallationId, otherRole],
    );
    const otherUrl = new URL('postgresql://localhost/postgres');
    otherUrl.username = otherRole;
    otherUrl.password = otherPassword;
    otherUrl.searchParams.set('host', String(fixture.owner.options.host));
    otherUrl.searchParams.set('port', String(fixture.owner.options.port));
    otherUrl.searchParams.set('options', '-c search_path=public');
    otherOwnerControl = openInstallationControlDatabase({
      connectionString: otherUrl.toString(),
      schema: fixture.schema,
    });

    const otherInitialBinding = await otherOwnerControl.read();
    expect(otherInitialBinding).toMatchObject({
      tenantId: fixture.otherTenantId,
      organizationId: otherOrganizationId,
      organizationGithubId: '43',
      installationId: otherInstallationId,
      githubInstallationId: '102',
      app: 'review',
      githubAppId: '201',
      revision: '0',
      state: 'active',
    });

    const otherDeliveryId = randomUUID();
    expect(
      await otherOwnerControl.apply({
        deliveryId: otherDeliveryId,
        expectedRevision: otherInitialBinding.revision,
        expectedBinding: otherInitialBinding,
        observation: {
          state: 'active',
          installationId: '102',
          appId: '201',
          accountId: '43',
          suspendedAt: null,
          repositories: [
            {
              id: '401',
              ownerId: '43',
              fullName: 'Installation-Org/alpha',
              defaultBranch: 'main',
              archived: false,
            },
          ],
        },
      }),
    ).toEqual({ status: 'applied', revision: '1', state: 'active' });

    const otherRepositories = await readRepositories(fixture.otherTenantId);
    expect(otherRepositories).toMatchObject([
      {
        githubRepoId: '401',
        ownerPrefix: 'Installation-Org',
        fullName: 'Installation-Org/alpha',
        defaultBranch: 'main',
        archived: false,
        tenantId: fixture.otherTenantId,
        organizationId: otherOrganizationId,
        installationId: otherInstallationId,
        reviewBinding: true,
      },
    ]);
    expect(otherRepositories[0]!.id).not.toBe(alphaId);
    expect(otherRepositories[0]!.organizationId).not.toBe(fixture.organizationId);

    // Tenant A remains completely unchanged.
    expect(await readRepositories(fixture.tenantId)).toEqual(expectedRestoredRepositories);
    expect(await readActiveBindings(fixture.tenantId, fixture.installationId)).toEqual(
      expectedRestoredBindings,
    );
    expect(await readAuditRows(fixture.tenantId, fixture.installationId)).toEqual(
      auditBeforeReplay,
    );
  });
});
