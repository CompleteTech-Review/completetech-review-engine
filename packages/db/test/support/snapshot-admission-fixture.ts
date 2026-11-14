import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '../../src/migrations.js';
import { openTenantDatabase } from '../../src/tenant-database.js';
import { startDisposablePostgres } from './disposable-postgres.js';

/** Owned authority fixture. Production operators must provision real verified mappings. */
export async function startSnapshotAdmissionFixture() {
  const postgres = await startDisposablePostgres();
  let database: ReturnType<typeof openTenantDatabase> | undefined;
  try {
    const schema = postgres.schema;
    const table = (name: string) => `"${schema}"."${name}"`;
    // DDL validates tenant-bound foreign keys across FORCE RLS tables. Use the
    // owned migration administrator; application calls below retain the restricted login.
    await runMigrations(postgres.admin, {
      directory: fileURLToPath(new URL('../../migrations/', import.meta.url)),
      schema,
    });
    const password = randomUUID();
    await postgres.admin.query(
      `CREATE ROLE snapshot_admission_service LOGIN PASSWORD '${password}'`,
    );
    await postgres.admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO snapshot_admission_service`);
    for (const name of ['installations', 'repositories', 'repository_installation_bindings']) {
      await postgres.admin.query(
        `GRANT SELECT, UPDATE ON ${table(name)} TO snapshot_admission_service`,
      );
    }
    for (const name of ['pull_requests', 'commit_snapshots', 'review_runs']) {
      await postgres.admin.query(
        `GRANT SELECT, INSERT, UPDATE ON ${table(name)} TO snapshot_admission_service`,
      );
    }
    const url = new URL('postgresql://localhost/postgres');
    url.username = 'snapshot_admission_service';
    url.password = password;
    url.searchParams.set('host', String(postgres.worker.options.host));
    url.searchParams.set('port', String(postgres.worker.options.port));
    database = openTenantDatabase({
      connectionString: url.toString(),
      schema,
      maxConnections: 2,
      transactionTimeoutMs: 60_000,
    });
    let number = 0;
    async function seedBinding(options: { app?: 'review' | 'planner'; tenantId?: string } = {}) {
      number++;
      const tenantId = options.tenantId ?? randomUUID();
      const organizationId = randomUUID();
      const installationId = randomUUID();
      const repositoryId = randomUUID();
      const app = options.app ?? 'review';
      const githubRepositoryId = 2000 + number;
      const githubInstallationId = 3000 + number;
      const githubAppId = app === 'review' ? 41 : 42;
      const owner = `fixture-${number}`;
      const repo = 'repo';
      await postgres.admin.query(
        `INSERT INTO ${table('tenants')}(id,slug,name) VALUES($1,$2,'Fixture') ON CONFLICT(id) DO NOTHING`,
        [tenantId, `admission-${number}`],
      );
      await postgres.admin.query(
        `INSERT INTO ${table('organizations')}(id,tenant_id,github_org_id,login) VALUES($1,$2,$3,$4)`,
        [organizationId, tenantId, 1000 + number, owner],
      );
      await postgres.admin.query(
        `INSERT INTO ${table('installations')}(id,tenant_id,organization_id,github_installation_id,app_slug,app_namespace,github_app_id)
         VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [
          installationId,
          tenantId,
          organizationId,
          githubInstallationId,
          `fixture-${app}`,
          app,
          githubAppId,
        ],
      );
      await postgres.admin.query(
        `INSERT INTO ${table('repositories')}(id,tenant_id,organization_id,installation_id,github_repo_id,full_name)
         VALUES($1,$2,$3,$4,$5,$6)`,
        [
          repositoryId,
          tenantId,
          organizationId,
          installationId,
          githubRepositoryId,
          `${owner}/${repo}`,
        ],
      );
      await postgres.admin.query(
        `INSERT INTO ${table('repository_installation_bindings')}(tenant_id,repository_id,installation_id,organization_id,app_namespace,github_app_id)
         VALUES($1,$2,$3,$4,$5,$6)`,
        [tenantId, repositoryId, installationId, organizationId, app, githubAppId],
      );
      return {
        tenantId,
        repositoryId,
        installationId,
        githubRepositoryId,
        githubInstallationId,
        githubAppId,
        app,
        owner,
        repo,
      };
    }
    return {
      postgres,
      database,
      schema,
      table,
      seedBinding,
      serviceConnectionString: url.toString(),
      async close() {
        await database?.close();
        await postgres.close();
      },
    };
  } catch (error) {
    await database?.close();
    await postgres.close();
    throw error;
  }
}
