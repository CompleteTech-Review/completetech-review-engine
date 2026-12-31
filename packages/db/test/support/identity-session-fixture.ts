import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '../../src/migrations.js';
import {
  openIdentitySessionStore,
  type IdentitySessionStoreOptions,
} from '../../src/identity-session-store.js';
import {
  openAuthorizationAuditStore,
  type AuthorizationAuditOptions,
} from '../../src/authorization-audit.js';
import { startDisposablePostgres } from './disposable-postgres.js';

/** An entirely owned cluster; migration credentials never enter an identity service. */
export async function startIdentitySessionFixture() {
  const cluster = await startDisposablePostgres();
  const schema = cluster.schema;
  const password = randomUUID();
  const tenantA = randomUUID(),
    tenantB = randomUUID();
  const orgA = randomUUID(),
    orgB = randomUUID();
  const memberA = randomUUID(),
    memberB = randomUUID();
  const repositoryA = randomUUID(),
    repositoryB = randomUUID();
  const installationA = randomUUID(),
    installationB = randomUUID(),
    plannerA = randomUUID();
  const stores: { close(): Promise<void> }[] = [];
  const connectionString = (role: string) => {
    const url = new URL('postgresql://localhost/postgres');
    url.username = role;
    url.password = password;
    url.searchParams.set('host', String(cluster.worker.options.host));
    url.searchParams.set('port', String(cluster.worker.options.port));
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
    for (const role of ['identity_service', 'identity_audit', 'identity_security']) {
      await cluster.admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${password}'`);
      await cluster.admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO ${role}`);
    }
    await cluster.admin.query(
      `GRANT SELECT ON "${schema}".tenants,"${schema}".organizations,"${schema}".members,"${schema}".roles,"${schema}".member_roles,"${schema}".repositories,"${schema}".installations,"${schema}".repository_installation_bindings,"${schema}".review_runs TO identity_service`,
    );
    await cluster.admin.query(
      `GRANT SELECT,INSERT,DELETE ON "${schema}".identity_oauth_states,"${schema}".identity_sessions TO identity_service`,
    );
    await cluster.admin.query(
      `GRANT UPDATE (session_hash,csrf_hash,privilege_fingerprint,last_seen_at,permission_refresh_id,permission_observed_at,permission_repositories) ON "${schema}".identity_sessions TO identity_service`,
    );
    await cluster.admin.query(`GRANT SELECT,INSERT ON "${schema}".audit_events TO identity_audit`);
    await cluster.admin.query(
      `GRANT SELECT,INSERT ON "${schema}".security_audit_events TO identity_security`,
    );
    await cluster.admin.query(
      `INSERT INTO "${schema}".tenants(id,slug,name) VALUES($1,'identity-a','A'),($2,'identity-b','B')`,
      [tenantA, tenantB],
    );
    await cluster.admin.query(
      `INSERT INTO "${schema}".organizations(id,tenant_id,github_org_id,login) VALUES($1,$2,100,'tenant-a'),($3,$4,200,'tenant-b')`,
      [orgA, tenantA, orgB, tenantB],
    );
    await cluster.admin.query(
      `INSERT INTO "${schema}".members(id,tenant_id,organization_id,github_user_id,login) VALUES($1,$2,$3,1001,'alice'),($4,$5,$6,2002,'bob')`,
      [memberA, tenantA, orgA, memberB, tenantB, orgB],
    );
    await cluster.admin.query(
      `INSERT INTO "${schema}".member_roles(tenant_id,member_id,role_id) SELECT $1,$2,id FROM "${schema}".roles WHERE tenant_id=$1 AND key='read_only_observer'`,
      [tenantA, memberA],
    );
    await cluster.admin.query(
      `INSERT INTO "${schema}".member_roles(tenant_id,member_id,role_id) SELECT $1,$2,id FROM "${schema}".roles WHERE tenant_id=$1 AND key='org_owner_admin'`,
      [tenantB, memberB],
    );
    await cluster.admin.query(
      `INSERT INTO "${schema}".installations(id,tenant_id,organization_id,github_installation_id,app_slug,app_namespace,github_app_id) VALUES($1,$2,$3,101,'review','review',8001),($4,$5,$6,202,'review','review',8001),($7,$2,$3,101,'planner','planner',8002)`,
      [installationA, tenantA, orgA, installationB, tenantB, orgB, plannerA],
    );
    await cluster.admin.query(
      `INSERT INTO "${schema}".repositories(id,tenant_id,organization_id,installation_id,github_repo_id,full_name) VALUES($1,$2,$3,$4,101,'tenant-a/repo-a'),($5,$6,$7,$8,202,'tenant-b/repo-b')`,
      [repositoryA, tenantA, orgA, installationA, repositoryB, tenantB, orgB, installationB],
    );
    await cluster.admin.query(
      `INSERT INTO "${schema}".repository_installation_bindings(tenant_id,repository_id,installation_id,organization_id,app_namespace,github_app_id) VALUES($1,$2,$3,$4,'review',8001),($5,$6,$7,$8,'review',8001),($1,$2,$9,$4,'planner',8002)`,
      [
        tenantA,
        repositoryA,
        installationA,
        orgA,
        tenantB,
        repositoryB,
        installationB,
        orgB,
        plannerA,
      ],
    );
    const sessionOptions: IdentitySessionStoreOptions = {
      connectionString: connectionString('identity_service'),
      schema,
      appNamespace: 'review',
      githubAppId: '8001',
    };
    const auditOptions: AuthorizationAuditOptions = {
      tenantConnectionString: connectionString('identity_audit'),
      securityConnectionString: connectionString('identity_security'),
      schema,
    };
    return {
      admin: cluster.admin,
      worker: cluster.worker,
      schema,
      tenantA,
      tenantB,
      orgA,
      orgB,
      memberA,
      memberB,
      repositoryA,
      repositoryB,
      installationA,
      installationB,
      plannerA,
      sessionOptions,
      auditOptions,
      store(overrides: Partial<IdentitySessionStoreOptions> = {}) {
        const store = openIdentitySessionStore({ ...sessionOptions, ...overrides });
        stores.push(store);
        return store;
      },
      audit() {
        const store = openAuthorizationAuditStore(auditOptions);
        stores.push(store);
        return store;
      },
      async seedReview(
        tenantId = tenantA,
        repositoryId = repositoryA,
        headSha = 'a'.repeat(40),
        pullRequestNumber = 1,
      ) {
        const pullRequestId = randomUUID(),
          snapshotId = randomUUID(),
          runId = randomUUID();
        await cluster.admin.query(
          `INSERT INTO "${schema}".pull_requests(id,tenant_id,repository_id,github_pr_number,title,author_login,base_ref,head_ref,state) VALUES($1,$2,$3,$4,'Synthetic identity fixture','alice','main','fixture','open') ON CONFLICT(tenant_id,repository_id,github_pr_number) DO UPDATE SET title=EXCLUDED.title RETURNING id`,
          [pullRequestId, tenantId, repositoryId, pullRequestNumber],
        );
        const pr = await cluster.admin.query<{ id: string }>(
          `SELECT id FROM "${schema}".pull_requests WHERE tenant_id=$1 AND repository_id=$2 AND github_pr_number=$3`,
          [tenantId, repositoryId, pullRequestNumber],
        );
        await cluster.admin.query(
          `INSERT INTO "${schema}".commit_snapshots(id,tenant_id,repository_id,pull_request_id,head_sha) VALUES($1,$2,$3,$4,$5)`,
          [snapshotId, tenantId, repositoryId, pr.rows[0]!.id, headSha],
        );
        await cluster.admin.query(
          `INSERT INTO "${schema}".review_runs(id,tenant_id,repository_id,pull_request_id,commit_snapshot_id,head_sha) VALUES($1,$2,$3,$4,$5,$6)`,
          [runId, tenantId, repositoryId, pr.rows[0]!.id, snapshotId, headSha],
        );
        return { runId, snapshotId, headSha, pullRequestNumber };
      },
      async close() {
        await Promise.all(stores.map((store) => store.close()));
        await cluster.close();
      },
    };
  } catch (error) {
    await Promise.allSettled(stores.map((store) => store.close()));
    await cluster.close();
    throw error;
  }
}
