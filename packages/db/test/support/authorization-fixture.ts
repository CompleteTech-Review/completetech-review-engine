import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '../../src/migrations.js';
import {
  openAuthorizationAuditStore,
  type AuthorizationAuditOptions,
  type TenantAuthorizationEvent,
} from '../../src/authorization-audit.js';
import { startDisposablePostgres } from './disposable-postgres.js';

/** Owns its entire cluster; service callbacks never receive this admin credential. */
export async function startAuthorizationFixture() {
  const cluster = await startDisposablePostgres();
  const schema = cluster.schema;
  const password = randomUUID();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const stores: ReturnType<typeof openAuthorizationAuditStore>[] = [];
  const connectionString = (role: string) => {
    const url = new URL('postgresql://localhost/postgres');
    url.username = role;
    url.password = password;
    url.searchParams.set('host', String(cluster.worker.options.host));
    url.searchParams.set('port', String(cluster.worker.options.port));
    // Intentional wrong namespace: composed store must override it on both paths.
    url.searchParams.set(
      'options',
      '-c search_path=public -c default_transaction_isolation=serializable',
    );
    return url.toString();
  };
  try {
    await runMigrations(cluster.worker, {
      directory: fileURLToPath(new URL('../../migrations/', import.meta.url)),
      schema,
    });
    for (const role of ['auth_tenant', 'auth_security']) {
      await cluster.admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${password}'`);
      await cluster.admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO ${role}`);
    }
    await cluster.admin.query(`GRANT SELECT, INSERT ON "${schema}".audit_events TO auth_tenant`);
    await cluster.admin.query(
      `GRANT SELECT, INSERT ON "${schema}".security_audit_events TO auth_security`,
    );
    await cluster.admin.query(
      `INSERT INTO "${schema}".tenants (id,slug,name) VALUES ($1,'auth-a','A'),($2,'auth-b','B')`,
      [tenantA, tenantB],
    );
    const options: AuthorizationAuditOptions = {
      tenantConnectionString: connectionString('auth_tenant'),
      securityConnectionString: connectionString('auth_security'),
      schema,
    };
    return {
      admin: cluster.admin,
      schema,
      tenantA,
      tenantB,
      options,
      event: (tenantId = tenantA): TenantAuthorizationEvent => ({
        id: randomUUID(),
        tenantId,
        actor: { type: 'user', id: 'verified:42' },
        action: 'review',
        scope: 'repository',
        outcome: 'allow',
        reason: 'permitted',
      }),
      store(overrides: Partial<AuthorizationAuditOptions> = {}) {
        const store = openAuthorizationAuditStore({ ...options, ...overrides });
        stores.push(store);
        return store;
      },
      async close() {
        await Promise.all(stores.map((store) => store.close()));
        await cluster.close();
      },
    };
  } catch (error) {
    await cluster.close();
    throw error;
  }
}
