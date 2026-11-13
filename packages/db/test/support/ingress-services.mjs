import { randomUUID } from 'node:crypto';
import { fileURLToPath, URL } from 'node:url';
import { startDisposablePostgres } from './disposable-postgres.js';
import { runMigrations } from '../../src/migrations.js';

/** Test-only owned PostgreSQL with distinct non-owner runtime logins. */
export async function createIngressDatabaseFixture() {
  const fixture = await startDisposablePostgres();
  const { schema, admin, worker } = fixture;
  try {
    await runMigrations(worker, {
      directory: fileURLToPath(new URL('../../migrations/', import.meta.url)),
      schema,
    });
    const password = randomUUID();
    for (const role of ['ingress_tenant', 'ingress_metadata']) {
      await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${password}'`);
      await admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO ${role}`);
    }
    const tables = await admin.query(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relkind='r' AND (c.relname='tenants' OR EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='tenant_id' AND NOT a.attisdropped))`,
      [schema],
    );
    for (const table of tables.rows)
      await admin.query(
        `GRANT SELECT,INSERT,UPDATE,DELETE ON "${schema}"."${table.relname}" TO ingress_tenant`,
      );
    await admin.query(
      `GRANT SELECT ON "${schema}".webhook_installation_routes,"${schema}".webhook_dispatch_routes TO ingress_metadata`,
    );
    const tenants = [randomUUID(), randomUUID()];
    const bindings = [];
    for (let tenant = 0; tenant < 2; tenant++) {
      const tenantId = tenants[tenant];
      await admin.query(`INSERT INTO "${schema}".tenants (id,slug,name) VALUES ($1,$2,$2)`, [
        tenantId,
        `joined-${tenant}`,
      ]);
      const organizationId = randomUUID();
      await admin.query(
        `INSERT INTO "${schema}".organizations (id,tenant_id,github_org_id,login) VALUES ($1,$2,$3,$4)`,
        [organizationId, tenantId, 3000 + tenant, `joined-${tenant}`],
      );
      for (const [appIndex, app] of ['review', 'planner'].entries()) {
        const binding = {
          app,
          appId: app === 'review' ? '101' : '202',
          tenantId,
          organizationId,
          installationId: randomUUID(),
          repositoryId: randomUUID(),
          githubInstallationId: String(1001 + tenant * 10 + appIndex),
          githubRepositoryId: String(2001 + tenant * 10 + appIndex),
        };
        bindings.push(binding);
        await admin.query(
          `INSERT INTO "${schema}".installations (id,tenant_id,organization_id,github_installation_id,app_slug,app_namespace,github_app_id) VALUES ($1,$2,$3,$4,$5,$5,$6)`,
          [
            binding.installationId,
            tenantId,
            binding.organizationId,
            binding.githubInstallationId,
            app,
            binding.appId,
          ],
        );
        await admin.query(
          `INSERT INTO "${schema}".repositories (id,tenant_id,organization_id,installation_id,github_repo_id,full_name) VALUES ($1,$2,$3,$4,$5,$6)`,
          [
            binding.repositoryId,
            tenantId,
            binding.organizationId,
            binding.installationId,
            binding.githubRepositoryId,
            `joined-${bindings.length}/repository`,
          ],
        );
        await admin.query(
          `INSERT INTO "${schema}".repository_installation_bindings (tenant_id,repository_id,installation_id,organization_id,app_namespace,github_app_id) VALUES ($1,$2,$3,$4,$5,$6)`,
          [
            tenantId,
            binding.repositoryId,
            binding.installationId,
            organizationId,
            app,
            binding.appId,
          ],
        );
      }
      const review = bindings[tenant * 2];
      const planner = bindings[tenant * 2 + 1];
      await admin.query(
        `INSERT INTO "${schema}".repository_installation_bindings (tenant_id,repository_id,installation_id,organization_id,app_namespace,github_app_id) VALUES ($1,$2,$3,$4,$5,$6)`,
        [
          tenantId,
          review.repositoryId,
          planner.installationId,
          organizationId,
          'planner',
          planner.appId,
        ],
      );
    }
    const connectionString = (role) => {
      const url = new URL('postgresql://localhost/postgres');
      url.username = role;
      url.password = password;
      url.searchParams.set('host', String(worker.options.host));
      url.searchParams.set('port', String(worker.options.port));
      return url.toString();
    };
    return {
      schema,
      bindings,
      tenantDatabaseUrl: connectionString('ingress_tenant'),
      metadataDatabaseUrl: connectionString('ingress_metadata'),
      query: (sql, values) => admin.query(sql.replaceAll('__SCHEMA__', `"${schema}"`), values),
      close: () => fixture.close(),
    };
  } catch (error) {
    await fixture.close();
    throw error;
  }
}
