// IPC-only integration fixture. Credentials travel only over the owning parent's
// private IPC channel, never stdout/stderr, files, or a public package export.
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '../../src/migrations.js';
import { startDisposablePostgres, type DisposablePostgres } from './disposable-postgres.js';

let fixture: DisposablePostgres | undefined;
let initializing = true;
let stopRequested = false;
let closing: Promise<void> | undefined;

function close(): Promise<void> {
  return (closing ??= (async () => {
    if (fixture) await fixture.close();
  })().catch(() => {
    process.exitCode = 1;
  }));
}

function stop(): void {
  stopRequested = true;
  if (!initializing) void close();
}

process.once('disconnect', stop);
process.once('SIGINT', stop);
process.once('SIGTERM', stop);

function continuing(): void {
  if (stopRequested || !process.connected) throw new Error('Evidence fixture stopped');
}

async function seed(tenantId: string, reviewRunId: string, headSha: string, number: number) {
  if (!fixture) throw new Error('Evidence fixture unavailable');
  const { admin, schema } = fixture;
  const organization = randomUUID();
  const installation = randomUUID();
  const repository = randomUUID();
  const pullRequest = randomUUID();
  const snapshot = randomUUID();
  const statements: Array<[string, unknown[]]> = [
    [
      `INSERT INTO "${schema}".tenants (id,slug,name) VALUES ($1,$2,'Synthetic evidence tenant')`,
      [tenantId, `evidence-service-${number}`],
    ],
    [
      `INSERT INTO "${schema}".organizations (id,tenant_id,github_org_id,login) VALUES ($1,$2,$3,$4)`,
      [organization, tenantId, number, `evidence-${number}`],
    ],
    [
      `INSERT INTO "${schema}".installations
      (id,tenant_id,organization_id,github_installation_id,app_slug) VALUES ($1,$2,$3,$4,'review')`,
      [installation, tenantId, organization, number],
    ],
    [
      `INSERT INTO "${schema}".repositories
      (id,tenant_id,organization_id,installation_id,github_repo_id,full_name)
      VALUES ($1,$2,$3,$4,$5,$6)`,
      [repository, tenantId, organization, installation, number, `evidence-${number}/repo`],
    ],
    [
      `INSERT INTO "${schema}".pull_requests
      (id,tenant_id,repository_id,github_pr_number,title,author_login,base_ref,head_ref,state)
      VALUES ($1,$2,$3,1,'Synthetic evidence','fixture','main','topic','open')`,
      [pullRequest, tenantId, repository],
    ],
    [
      `INSERT INTO "${schema}".commit_snapshots
      (id,tenant_id,repository_id,pull_request_id,head_sha) VALUES ($1,$2,$3,$4,$5)`,
      [snapshot, tenantId, repository, pullRequest, headSha],
    ],
    [
      `INSERT INTO "${schema}".review_runs
      (id,tenant_id,repository_id,pull_request_id,commit_snapshot_id,head_sha)
      VALUES ($1,$2,$3,$4,$5,$6)`,
      [reviewRunId, tenantId, repository, pullRequest, snapshot, headSha],
    ],
  ];
  for (const [sql, values] of statements) {
    continuing();
    await admin.query(sql, values);
  }
  return { tenantId, reviewRunId, headSha };
}

try {
  if (!process.send) throw new Error('Evidence fixture requires an owning IPC parent');
  fixture = await startDisposablePostgres();
  continuing();
  await runMigrations(fixture.worker, {
    directory: fileURLToPath(new URL('../../migrations/', import.meta.url)),
    schema: fixture.schema,
  });
  continuing();
  const tenants = [
    await seed(randomUUID(), randomUUID(), 'a'.repeat(40), 1),
    await seed(randomUUID(), randomUUID(), 'b'.repeat(40), 2),
  ];
  const password = randomUUID();
  await fixture.admin.query(`CREATE ROLE evidence_service LOGIN PASSWORD '${password}'`);
  await fixture.admin.query(`GRANT USAGE ON SCHEMA "${fixture.schema}" TO evidence_service`);
  await fixture.admin.query(
    `GRANT SELECT, INSERT, UPDATE ON "${fixture.schema}".evidence_artifacts TO evidence_service`,
  );
  continuing();
  const connection = new URL('postgresql://evidence_service@localhost/postgres');
  connection.password = password;
  connection.searchParams.set('host', String(fixture.worker.options.host));
  connection.searchParams.set('port', String(fixture.worker.options.port));
  await new Promise<void>((resolve, reject) => {
    process.send?.(
      {
        type: 'ready',
        connectionString: connection.toString(),
        schema: fixture!.schema,
        tenants,
        supervisorPid: fixture!.supervisorPid,
        watchdogPid: fixture!.watchdogPid,
        serverPid: fixture!.serverPid,
      },
      (error) => (error ? reject(error) : resolve()),
    );
  });
} catch {
  // Driver errors or IPC state must not leak a connection string or seed content.
  if (!stopRequested) {
    process.exitCode = 1;
    if (process.connected) process.send?.({ type: 'failed' }, () => {});
  }
  stopRequested = true;
} finally {
  initializing = false;
  if (stopRequested) await close();
}
