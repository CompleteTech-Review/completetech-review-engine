import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { discoverMigrations, runMigrations } from '../../src/migrations.js';
import { openTenantDatabase } from '../../src/tenant-database.js';
import { startDisposablePostgres } from './disposable-postgres.js';

/** Owned PostgreSQL with actual narrow LOGIN; no production grants/identity are seeded. */
export async function startEvaluationFixture() {
  const directory = fileURLToPath(new URL('../../migrations/', import.meta.url));
  const versions = new Set(discoverMigrations(directory).map((m) => m.version));
  for (let i = 1; i <= 31; i++)
    if (!versions.has(String(i).padStart(4, '0')))
      throw new Error(
        'evaluation fixture requires the complete migration dependency chain through0031',
      );
  const postgres = await startDisposablePostgres();
  let database: ReturnType<typeof openTenantDatabase> | undefined;
  try {
    const schema = postgres.schema;
    const table = (name: string) => `"${schema}"."${name}"`;
    await runMigrations(postgres.worker, { directory, schema });
    const role = 'eval_runtime_service';
    const password = randomUUID();
    await postgres.admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${password}'`);
    await postgres.admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO ${role}`);
    await postgres.admin.query(
      `GRANT SELECT,INSERT ON ${table('eval_corpora')},${table('eval_results')} TO ${role}`,
    );
    await postgres.admin.query(`GRANT SELECT,INSERT,UPDATE ON ${table('eval_runs')} TO ${role}`);
    const url = new URL('postgresql://localhost/postgres');
    url.username = role;
    url.password = password;
    url.searchParams.set('host', String(postgres.worker.options.host));
    url.searchParams.set('port', String(postgres.worker.options.port));
    database = openTenantDatabase({
      connectionString: url.toString(),
      schema,
      maxConnections: 3,
      transactionTimeoutMs: 30000,
    });
    let number = 0;
    async function seedTenant() {
      const tenantId = randomUUID();
      await postgres.admin.query(
        `INSERT INTO ${table('tenants')}(id,slug,name) VALUES($1,$2,'Synthetic evaluation fixture')`,
        [tenantId, `eval-${++number}`],
      );
      return tenantId;
    }
    return {
      postgres,
      database,
      schema,
      role,
      table,
      seedTenant,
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
