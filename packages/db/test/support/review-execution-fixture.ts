import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '../../src/migrations.js';
import { openTenantDatabase } from '../../src/tenant-database.js';
import { startDisposablePostgres } from './disposable-postgres.js';

/** Owned real PostgreSQL fixture; production callers never seed authority this way. */
export async function startReviewExecutionFixture() {
  const postgres = await startDisposablePostgres();
  let database: ReturnType<typeof openTenantDatabase> | undefined;
  try {
    const schema = postgres.schema;
    const table = (name: string) => `"${schema}"."${name}"`;
    await runMigrations(postgres.worker, {
      directory: fileURLToPath(new URL('../../migrations/', import.meta.url)),
      schema,
    });
    const password = randomUUID();
    await postgres.admin.query(`CREATE ROLE mock_execution_service LOGIN PASSWORD '${password}'`);
    await postgres.admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO mock_execution_service`);
    for (const name of [
      'review_runs',
      'commit_snapshots',
      'pull_requests',
      'repositories',
      'installations',
    ]) {
      await postgres.admin.query(
        `GRANT SELECT, UPDATE ON ${table(name)} TO mock_execution_service`,
      );
    }
    await postgres.admin.query(
      `GRANT SELECT, INSERT ON ${table('review_execution_evidence')} TO mock_execution_service`,
    );
    await postgres.admin.query(
      `GRANT SELECT ON ${table('review_workflow_handoffs')} TO mock_execution_service`,
    );
    await postgres.admin.query(
      `GRANT SELECT (reference_id,tenant_id,run_id) ON ${table('webhook_workflow_receipts')} TO mock_execution_service`,
    );
    await postgres.admin.query(
      `GRANT SELECT, INSERT ON ${table('review_transport_outcomes')} TO mock_execution_service`,
    );
    const url = new URL('postgresql://localhost/postgres');
    url.username = 'mock_execution_service';
    url.password = password;
    url.searchParams.set('host', String(postgres.worker.options.host));
    url.searchParams.set('port', String(postgres.worker.options.port));
    database = openTenantDatabase({
      connectionString: url.toString(),
      schema,
      maxConnections: 2,
      transactionTimeoutMs: 30_000,
    });
    let number = 0;
    async function seed(files: unknown = [{ path: 'src/a.ts', content: 'export const a = 1;' }]) {
      const tenantId = randomUUID();
      const organizationId = randomUUID();
      const installationId = randomUUID();
      const repositoryId = randomUUID();
      const pullRequestId = randomUUID();
      const snapshotId = randomUUID();
      const runId = randomUUID();
      const headSha = 'a'.repeat(40);
      number++;
      await postgres.admin.query(
        `INSERT INTO ${table('tenants')}(id,slug,name) VALUES($1,$2,'Fixture')`,
        [tenantId, `mock-${number}`],
      );
      await postgres.admin.query(
        `INSERT INTO ${table('organizations')}(id,tenant_id,github_org_id,login) VALUES($1,$2,$3,'fixture')`,
        [organizationId, tenantId, number],
      );
      await postgres.admin.query(
        `INSERT INTO ${table('installations')}(id,tenant_id,organization_id,github_installation_id,app_slug) VALUES($1,$2,$3,$4,'completetech-review')`,
        [installationId, tenantId, organizationId, number],
      );
      await postgres.admin.query(
        `INSERT INTO ${table('repositories')}(id,tenant_id,organization_id,installation_id,github_repo_id,full_name) VALUES($1,$2,$3,$4,$5,'fixture/repo')`,
        [repositoryId, tenantId, organizationId, installationId, number],
      );
      await postgres.admin.query(
        `INSERT INTO ${table('pull_requests')}(id,tenant_id,repository_id,github_pr_number,title,author_login,base_ref,head_ref,state) VALUES($1,$2,$3,1,'Fixture','fixture','main','branch','open')`,
        [pullRequestId, tenantId, repositoryId],
      );
      await postgres.admin.query(
        `INSERT INTO ${table('commit_snapshots')}(id,tenant_id,repository_id,pull_request_id,head_sha,files) VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
        [snapshotId, tenantId, repositoryId, pullRequestId, headSha, JSON.stringify(files)],
      );
      await postgres.admin.query(
        `INSERT INTO ${table('review_runs')}(id,tenant_id,repository_id,pull_request_id,commit_snapshot_id,head_sha) VALUES($1,$2,$3,$4,$5,$6)`,
        [runId, tenantId, repositoryId, pullRequestId, snapshotId, headSha],
      );
      return {
        tenantId,
        runId,
        expectedHeadSha: headSha,
        expectedRepository: 'fixture/repo',
        expectedPullRequestNumber: 1,
        snapshotId,
      };
    }
    return {
      postgres,
      database,
      schema,
      serviceConnectionString: url.toString(),
      seed,
      table,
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
