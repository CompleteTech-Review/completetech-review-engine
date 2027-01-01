import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startInstallationLifecycleFixture } from './support/installation-lifecycle-fixture.js';

const enabled =
  process.env['DB_TESTS_REQUIRED'] === '1' || process.env['CTR_FIXTURE_TESTS'] === '1';

describe.skipIf(!enabled)('renamed repository transfer cycle', () => {
  let fixture: Awaited<ReturnType<typeof startInstallationLifecycleFixture>>;

  beforeEach(async () => {
    fixture = await startInstallationLifecycleFixture();
  }, 30_000);

  afterEach(async () => {
    await fixture?.close();
  }, 30_000);

  it('preserves identity through transfer, return, and replay of the first transfer', async () => {
    const oldControl = fixture.store();
    const newInstallation = randomUUID();
    const newOrg = randomUUID();
    const newRole = `installation_control_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const newPassword = randomUUID();
    const newConnection = new URL(fixture.connectionString);
    newConnection.username = newRole;
    newConnection.password = newPassword;

    await fixture.admin.query(
      `INSERT INTO "${fixture.schema}".organizations(id,tenant_id,github_org_id,login) VALUES($1,$2,84,'return-org')`,
      [newOrg, fixture.otherTenantId],
    );
    await fixture.admin.query(
      `INSERT INTO "${fixture.schema}".installations(id,tenant_id,organization_id,github_installation_id,app_slug,app_namespace,github_app_id) VALUES($1,$2,$3,102,'review','review',201)`,
      [newInstallation, fixture.otherTenantId, newOrg],
    );
    await fixture.admin.query(`CREATE ROLE ${newRole} LOGIN PASSWORD '${newPassword}'`);
    await fixture.admin.query(`GRANT USAGE ON SCHEMA "${fixture.schema}" TO ${newRole}`);
    await fixture.admin.query(
      `GRANT EXECUTE ON FUNCTION "${fixture.schema}".installation_lifecycle_read(text),"${fixture.schema}".installation_lifecycle_apply(text,uuid,bigint,jsonb,jsonb) TO ${newRole}`,
    );
    await fixture.owner.query(
      `INSERT INTO "${fixture.schema}".installation_control_grants(role_oid,role_name,routing_tenant,organization_id,installation_id,app_namespace,github_app_id) SELECT oid,rolname,$1,$2,$3,'review',201 FROM pg_roles WHERE rolname=$4`,
      [fixture.otherTenantId, newOrg, newInstallation, newRole],
    );
    const newControl = fixture.store({ connectionString: newConnection.toString() });

    const repo = (id: string, ownerId: string, fullName: string) => ({
      id,
      ownerId,
      fullName,
      defaultBranch: 'main',
      archived: false,
    });
    const apply = async (
      store: typeof oldControl,
      observation: ReturnType<typeof fixture.observation>,
      deliveryId = randomUUID(),
    ) => {
      const binding = await store.read();
      const result = await store.apply({
        deliveryId,
        expectedRevision: binding.revision,
        expectedBinding: binding,
        observation,
      });
      return { result, deliveryId };
    };
    const readScope = async (tenantId: string) =>
      fixture.tenantDatabase.transaction(
        tenantId,
        async (q) =>
          (
            await q.query<{ repositoryId: string; fullName: string; installationId: string }>(
              `SELECT r.github_repo_id::text AS "repositoryId",r.full_name AS "fullName",b.installation_id::text AS "installationId"
           FROM repositories r JOIN repository_installation_bindings b ON b.tenant_id=r.tenant_id AND b.repository_id=r.id
           WHERE b.app_namespace='review' ORDER BY r.github_repo_id`,
            )
          ).rows,
      );

    const original = fixture.observation({
      repositories: [
        repo('301', '42', 'installation-org/before-transfer'),
        repo('302', '42', 'installation-org/old-control'),
      ],
    });
    expect((await apply(oldControl, original)).result.status).toBe('applied');
    const firstTransferObservation = fixture.observation({
      repositories: [repo('302', '42', 'installation-org/old-control')],
    });
    const firstTransfer = await apply(oldControl, firstTransferObservation);
    expect(firstTransfer.result).toMatchObject({ status: 'applied', revision: '2' });
    expect(await readScope(fixture.tenantId)).toEqual([
      {
        repositoryId: '302',
        fullName: 'installation-org/old-control',
        installationId: fixture.installationId,
      },
    ]);

    const receiving = fixture.observation({
      installationId: '102',
      accountId: '84',
      repositories: [
        repo('301', '84', 'return-org/during-transfer'),
        repo('303', '84', 'return-org/new-control'),
      ],
    });
    await apply(newControl, receiving);
    expect(await readScope(fixture.otherTenantId)).toEqual([
      {
        repositoryId: '301',
        fullName: 'return-org/during-transfer',
        installationId: newInstallation,
      },
      { repositoryId: '303', fullName: 'return-org/new-control', installationId: newInstallation },
    ]);

    // The return is an explicit current installation scope observation; names never grant access.
    const returned = fixture.observation({
      repositories: [
        repo('301', '42', 'installation-org/returned-renamed'),
        repo('302', '42', 'installation-org/old-control'),
      ],
    });
    await apply(oldControl, returned);
    const restoredScope = await readScope(fixture.tenantId);
    expect(restoredScope).toEqual([
      {
        repositoryId: '301',
        fullName: 'installation-org/returned-renamed',
        installationId: fixture.installationId,
      },
      {
        repositoryId: '302',
        fullName: 'installation-org/old-control',
        installationId: fixture.installationId,
      },
    ]);
    expect(await readScope(fixture.otherTenantId)).toEqual([
      {
        repositoryId: '301',
        fullName: 'return-org/during-transfer',
        installationId: newInstallation,
      },
      { repositoryId: '303', fullName: 'return-org/new-control', installationId: newInstallation },
    ]);

    const beforeReplay = await fixture.admin.query<{ receipts: number; revision: string }>(
      `SELECT (SELECT count(*) FROM "${fixture.schema}".installation_lifecycle_receipts WHERE tenant_id=$1 AND installation_id=$2)::int AS receipts,
              (SELECT revision::text FROM "${fixture.schema}".installation_lifecycle_state WHERE tenant_id=$1 AND installation_id=$2) AS revision`,
      [fixture.tenantId, fixture.installationId],
    );
    const current = await oldControl.read();
    expect(
      await oldControl.apply({
        deliveryId: firstTransfer.deliveryId,
        expectedRevision: current.revision,
        expectedBinding: current,
        observation: firstTransferObservation,
      }),
    ).toEqual({ status: 'replayed', revision: '2', state: 'active' });
    expect(await readScope(fixture.tenantId)).toEqual(restoredScope);
    const afterReplay = await fixture.admin.query<{ receipts: number; revision: string }>(
      `SELECT (SELECT count(*) FROM "${fixture.schema}".installation_lifecycle_receipts WHERE tenant_id=$1 AND installation_id=$2)::int AS receipts,
              (SELECT revision::text FROM "${fixture.schema}".installation_lifecycle_state WHERE tenant_id=$1 AND installation_id=$2) AS revision`,
      [fixture.tenantId, fixture.installationId],
    );
    expect(afterReplay.rows).toEqual(beforeReplay.rows);
    const audit = await fixture.admin.query<{
      delivery_id: string;
      tenant_id: string;
      installation_id: string;
      revision: string;
    }>(
      `SELECT delivery_id::text,tenant_id::text,installation_id::text,revision::text FROM "${fixture.schema}".installation_lifecycle_receipts
       WHERE delivery_id=$1`,
      [firstTransfer.deliveryId],
    );
    expect(audit.rows).toEqual([
      {
        delivery_id: firstTransfer.deliveryId,
        tenant_id: fixture.tenantId,
        installation_id: fixture.installationId,
        revision: '2',
      },
    ]);
  }, 60_000);
});
