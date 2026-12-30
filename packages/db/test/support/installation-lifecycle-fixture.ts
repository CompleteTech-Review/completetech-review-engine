import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { runMigrations } from '../../src/migrations.js';
import {
  openInstallationControlDatabase,
  type LifecycleControlObservation,
} from '../../src/installation-lifecycle.js';
import { openTenantDatabase } from '../../src/tenant-database.js';
import { startDisposablePostgres } from './disposable-postgres.js';

/** Entire cluster, login, grants, data and lifecycle belong to this fixture only. */
export async function startInstallationLifecycleFixture() {
  const cluster = await startDisposablePostgres();
  const schema = cluster.schema;
  const password = randomUUID();
  const role = 'installation_control';
  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const organizationId = randomUUID();
  const installationId = randomUUID();
  const stores: ReturnType<typeof openInstallationControlDatabase>[] = [];
  let tenantDatabase: ReturnType<typeof openTenantDatabase> | undefined;
  let raw: Pool | undefined;
  try {
    await runMigrations(cluster.worker, {
      directory: fileURLToPath(new URL('../../migrations/', import.meta.url)),
      schema,
    });
    await cluster.admin.query(
      `INSERT INTO "${schema}".tenants(id,slug,name) VALUES($1,'installation-a','A'),($2,'installation-b','B')`,
      [tenantId, otherTenantId],
    );
    await cluster.admin.query(
      `INSERT INTO "${schema}".organizations(id,tenant_id,github_org_id,login) VALUES($1,$2,42,'installation-org')`,
      [organizationId, tenantId],
    );
    await cluster.admin.query(
      `INSERT INTO "${schema}".installations(id,tenant_id,organization_id,github_installation_id,app_slug,app_namespace,github_app_id) VALUES($1,$2,$3,101,'review','review',201)`,
      [installationId, tenantId, organizationId],
    );
    await cluster.admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${password}'`);
    await cluster.admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO ${role}`);
    await cluster.admin.query(
      `GRANT EXECUTE ON FUNCTION "${schema}".installation_lifecycle_read(text),"${schema}".installation_lifecycle_apply(text,uuid,bigint,jsonb,jsonb) TO ${role}`,
    );
    await cluster.worker.query(
      `INSERT INTO "${schema}".installation_control_grants(role_oid,role_name,routing_tenant,organization_id,installation_id,app_namespace,github_app_id) SELECT oid,rolname,$1,$2,$3,'review',201 FROM pg_roles WHERE rolname=$4`,
      [tenantId, organizationId, installationId, role],
    );
    const servicePassword = randomUUID();
    await cluster.admin.query(
      `CREATE ROLE lifecycle_review_service LOGIN PASSWORD '${servicePassword}'`,
    );
    await cluster.admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO lifecycle_review_service`);
    for (const name of ['installations', 'repositories', 'repository_installation_bindings'])
      await cluster.admin.query(
        `GRANT SELECT, UPDATE ON "${schema}"."${name}" TO lifecycle_review_service`,
      );
    for (const name of ['pull_requests', 'commit_snapshots', 'review_runs'])
      await cluster.admin.query(
        `GRANT SELECT, INSERT, UPDATE ON "${schema}"."${name}" TO lifecycle_review_service`,
      );
    await cluster.admin.query(
      `GRANT SELECT, INSERT ON "${schema}"."review_execution_evidence" TO lifecycle_review_service`,
    );
    const serviceUrl = new URL('postgresql://localhost/postgres');
    serviceUrl.username = 'lifecycle_review_service';
    serviceUrl.password = servicePassword;
    serviceUrl.searchParams.set('host', String(cluster.worker.options.host));
    serviceUrl.searchParams.set('port', String(cluster.worker.options.port));
    tenantDatabase = openTenantDatabase({
      connectionString: serviceUrl.toString(),
      schema,
      maxConnections: 2,
      transactionTimeoutMs: 30_000,
    });
    const url = new URL('postgresql://localhost/postgres');
    url.username = role;
    url.password = password;
    url.searchParams.set('host', String(cluster.worker.options.host));
    url.searchParams.set('port', String(cluster.worker.options.port));
    url.searchParams.set('options', '-c search_path=public');
    const connectionString = url.toString();
    raw = new Pool({ connectionString, max: 1 });
    raw.on('error', () => {});
    const observation = (
      overrides: Partial<LifecycleControlObservation> = {},
    ): LifecycleControlObservation => ({
      state: 'active',
      installationId: '101',
      appId: '201',
      accountId: '42',
      suspendedAt: null,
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
      ...overrides,
    });
    return {
      schema,
      role,
      tenantId,
      otherTenantId,
      organizationId,
      installationId,
      raw,
      admin: cluster.admin,
      owner: cluster.worker,
      connectionString,
      tenantDatabase,
      observation,
      store(overrides: Partial<Parameters<typeof openInstallationControlDatabase>[0]> = {}) {
        const store = openInstallationControlDatabase({ connectionString, schema, ...overrides });
        stores.push(store);
        return store;
      },
      async close() {
        await tenantDatabase?.close();
        await Promise.all(stores.map((store) => store.close()));
        await raw?.end();
        await cluster.close();
      },
    };
  } catch (error) {
    await tenantDatabase?.close();
    await Promise.all(stores.map((store) => store.close()));
    await raw?.end();
    await cluster.close();
    throw error;
  }
}
