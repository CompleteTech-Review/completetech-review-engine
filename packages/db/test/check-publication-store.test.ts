import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCheckPublicationStore, type CheckClaim } from '../src/check-publication-store.js';
import { runMigrations } from '../src/migrations.js';
import { openTenantDatabase, type TenantDatabase } from '../src/tenant-database.js';
import { startDisposablePostgres, type DisposablePostgres } from './support/disposable-postgres.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const headSha = 'a'.repeat(40);
const detailsUrl = 'https://dashboard.example/runs/fixture';

describe.skipIf(!enabled)('terminal check dispatch with real tenant service credentials', () => {
  let postgres: DisposablePostgres;
  let database: TenantDatabase;
  let store: ReturnType<typeof createCheckPublicationStore>;
  let number = 0;
  const table = (name: string) => `"${postgres.schema}"."${name}"`;
  beforeAll(async () => {
    postgres = await startDisposablePostgres();
    await runMigrations(postgres.worker, {
      directory: fileURLToPath(new URL('../migrations/', import.meta.url)),
      schema: postgres.schema,
    });
    const password = randomUUID();
    await postgres.admin.query(`CREATE ROLE check_publisher_service LOGIN PASSWORD '${password}'`);
    await postgres.admin.query(
      `GRANT USAGE ON SCHEMA "${postgres.schema}" TO check_publisher_service`,
    );
    for (const name of [
      'review_runs',
      'review_execution_evidence',
      'repositories',
      'pull_requests',
      'repository_installation_bindings',
      'installations',
    ])
      await postgres.admin.query(
        `GRANT SELECT,UPDATE ON ${table(name)} TO check_publisher_service`,
      );
    for (const name of ['github_publications', 'review_checks', 'check_publication_dispatch'])
      await postgres.admin.query(
        `GRANT SELECT,INSERT,UPDATE ON ${table(name)} TO check_publisher_service`,
      );
    const url = new URL('postgresql://localhost/postgres');
    url.username = 'check_publisher_service';
    url.password = password;
    url.searchParams.set('host', String(postgres.worker.options.host));
    url.searchParams.set('port', String(postgres.worker.options.port));
    database = openTenantDatabase({
      connectionString: url.toString(),
      schema: postgres.schema,
      maxConnections: 2,
    });
    store = createCheckPublicationStore(database);
  }, 30_000);
  afterAll(async () => {
    await database?.close();
    await postgres?.close();
  });

  // These deliberately synthetic receipts exercise the store boundary only. The
  // runnable publisher tests separately feed the actual configured worker output.
  async function seed() {
    number++;
    const tenantId = randomUUID(),
      org = randomUUID(),
      install = randomUUID(),
      repo = randomUUID(),
      pr = randomUUID(),
      snapshot = randomUUID(),
      runId = randomUUID();
    await postgres.admin.query(
      `INSERT INTO ${table('tenants')}(id,slug,name) VALUES($1,$2,'Fixture')`,
      [tenantId, `publisher-${number}`],
    );
    await postgres.admin.query(
      `INSERT INTO ${table('organizations')}(id,tenant_id,github_org_id,login) VALUES($1,$2,$3,'fixture')`,
      [org, tenantId, number],
    );
    await postgres.admin.query(
      `INSERT INTO ${table('installations')}(id,tenant_id,organization_id,github_installation_id,app_slug,app_namespace,github_app_id) VALUES($1,$2,$3,$4,'completetech-review','review',81)`,
      [install, tenantId, org, number],
    );
    await postgres.admin.query(
      `INSERT INTO ${table('repositories')}(id,tenant_id,organization_id,installation_id,github_repo_id,full_name) VALUES($1,$2,$3,$4,$5,'fixture/repo')`,
      [repo, tenantId, org, install, number],
    );
    await postgres.admin.query(
      `INSERT INTO ${table('repository_installation_bindings')}(tenant_id,repository_id,installation_id,organization_id,app_namespace,github_app_id) VALUES($1,$2,$3,$4,'review',81)`,
      [tenantId, repo, install, org],
    );
    await postgres.admin.query(
      `INSERT INTO ${table('pull_requests')}(id,tenant_id,repository_id,github_pr_number,title,author_login,base_ref,head_ref,state) VALUES($1,$2,$3,1,'Fixture','fixture','main','feature','open')`,
      [pr, tenantId, repo],
    );
    await postgres.admin.query(
      `INSERT INTO ${table('commit_snapshots')}(id,tenant_id,repository_id,pull_request_id,head_sha) VALUES($1,$2,$3,$4,$5)`,
      [snapshot, tenantId, repo, pr, headSha],
    );
    await postgres.admin.query(
      `INSERT INTO ${table('review_runs')}(id,tenant_id,repository_id,pull_request_id,commit_snapshot_id,head_sha,status,decision) VALUES($1,$2,$3,$4,$5,$6,'completed','non_blocking')`,
      [runId, tenantId, repo, pr, snapshot, headSha],
    );
    const composerRunId = createHash('sha256')
      .update([tenantId, 'fixture/repo', 1, headSha].join(':'))
      .digest('hex')
      .slice(0, 32);
    const publication = {
      dryRun: true,
      writes: [],
      runId: composerRunId,
      headSha,
      repository: 'fixture/repo',
      pullRequestNumber: 1,
      summary: { runId: composerRunId, headSha, checkConclusion: 'success' },
      check: {
        name: 'CompleteTech Review',
        head_sha: headSha,
        status: 'completed',
        conclusion: 'success',
        output: { title: 'Review complete', summary: 'No findings', text: 'Synthetic fixture' },
      },
    };
    await postgres.admin.query(
      `INSERT INTO ${table('review_execution_evidence')}(tenant_id,review_run_id,head_sha,input_digest,configuration_digest,evidence_digest,input_document,configuration,outcome,execution_status,decision) VALUES($1,$2,$3,$4,$4,$4,'{}','{}',$5,'completed','non_blocking')`,
      [
        tenantId,
        runId,
        headSha,
        'b'.repeat(64),
        JSON.stringify({ status: 'completed', decision: 'non_blocking', publication }),
      ],
    );
    return { tenantId, runId, detailsUrl, install, repo, pr };
  }
  async function prepared() {
    const input = await seed();
    return { input, intent: await store.prepare(input) };
  }
  async function claimed() {
    const { input, intent } = await prepared();
    const claim = await store.claim({
      tenantId: input.tenantId,
      publicationId: intent.publicationId,
    });
    expect(claim).not.toBeNull();
    return { input, intent, claim: claim! };
  }
  async function expire(claim: CheckClaim) {
    await postgres.admin.query(
      `UPDATE ${table('check_publication_dispatch')} SET lease_until=clock_timestamp()-interval '1 second',next_attempt_at=clock_timestamp()-interval '1 second' WHERE publication_id=$1`,
      [claim.publicationId],
    );
  }
  it('prepares only from the persisted receipt and returns the same immutable intent on replay', async () => {
    const { input, intent } = await prepared();
    expect(await store.prepare(input)).toEqual(intent);
    expect(intent.binding).toMatchObject({
      app: 'review',
      appId: 81,
      owner: 'fixture',
      repo: 'repo',
      headSha,
    });
    expect(intent.externalId).toBe(`ctr-check:${input.runId}:81`);
    expect(
      (
        await postgres.admin.query(
          `SELECT id FROM ${table('github_publications')} WHERE review_run_id=$1`,
          [input.runId],
        )
      ).rowCount,
    ).toBe(1);
    await expect(
      store.prepare({ ...input, detailsUrl: 'https://other.example/' }),
    ).rejects.toMatchObject({ name: 'TenantDatabaseError', reason: 'unavailable' });
  });
  it('denies another tenant both reading and claiming an existing publication', async () => {
    const { input, intent } = await prepared();
    const other = await seed();
    await expect(
      store.read({ tenantId: other.tenantId, publicationId: intent.publicationId }),
    ).rejects.toMatchObject({ name: 'TenantDatabaseError', reason: 'unavailable' });
    await expect(
      store.claim({ tenantId: other.tenantId, publicationId: intent.publicationId }),
    ).rejects.toMatchObject({ name: 'TenantDatabaseError', reason: 'unavailable' });
    expect(
      (await store.read({ tenantId: input.tenantId, publicationId: intent.publicationId })).phase,
    ).toBe('prepared');
  });
  it('allows only one concurrent first sender and keeps a leased attempt busy', async () => {
    const { input, intent } = await prepared();
    const results = await Promise.all([
      store.claim({ tenantId: input.tenantId, publicationId: intent.publicationId }),
      store.claim({ tenantId: input.tenantId, publicationId: intent.publicationId }),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(results.find(Boolean)?.permitsCreate).toBe(true);
  });
  it('never grants create again after owner loss, even if the original caller never reached POST', async () => {
    const { claim } = await claimed();
    await expire(claim);
    const recovered = await store.claim({
      tenantId: claim.tenantId,
      publicationId: claim.publicationId,
    });
    expect(recovered).toMatchObject({ permitsCreate: false, authorityValid: true });
    expect(BigInt(recovered!.epoch)).toBe(BigInt(claim.epoch) + 1n);
    await expect(
      store.finish(claim, {
        kind: 'published',
        remoteId: 1,
        remoteUrl: 'https://github.com/fixture/repo/runs/1',
      }),
    ).rejects.toMatchObject({ name: 'TenantDatabaseError', reason: 'unavailable' });
    await store.finish(recovered!, { kind: 'uncertain' });
    expect((await store.read(claim)).phase).toBe('uncertain');
  });
  it('preserves uncertainty during deferred reconciliation without permitting another create', async () => {
    const { claim } = await claimed();
    await store.finish(claim, { kind: 'uncertain' });
    const recovered = (await store.claim(claim))!;
    expect(recovered.permitsCreate).toBe(false);
    await store.finish(recovered, { kind: 'rate_limited', retryAfterMs: 60_000 });
    expect((await store.read(claim)).phase).toBe('uncertain');
    expect(await store.claim(claim)).toBeNull();
  });
  it('defers a definitely rejected first create for Retry-After before granting another attempt', async () => {
    const { claim } = await claimed();
    await store.finish(claim, { kind: 'rate_limited', retryAfterMs: 60_000 });
    expect((await store.read(claim)).phase).toBe('prepared');
    expect(await store.claim(claim)).toBeNull();
    await postgres.admin.query(
      `UPDATE ${table('check_publication_dispatch')} SET next_attempt_at=clock_timestamp()-interval '1 second' WHERE publication_id=$1`,
      [claim.publicationId],
    );
    expect((await store.claim(claim))?.permitsCreate).toBe(true);
  });
  it('honors a definite Retry-After longer than one day without truncation', async () => {
    const { claim } = await claimed();
    const before = (
      await postgres.admin.query<{ before: Date }>('SELECT clock_timestamp() AS before')
    ).rows[0]!.before;
    await store.finish(claim, { kind: 'rate_limited', retryAfterMs: 86_401_000 });
    const row = await postgres.admin.query<{ honored: boolean }>(
      `SELECT next_attempt_at >= $2::timestamptz + interval '86401 seconds' AS honored FROM ${table('check_publication_dispatch')} WHERE publication_id=$1`,
      [claim.publicationId, before.toISOString()],
    );
    expect(row.rows[0]?.honored).toBe(true);
    expect(await store.claim(claim)).toBeNull();
  });
  it('abandons a future prepared retry without making it eligible to send again', async () => {
    const { claim } = await claimed();
    await store.finish(claim, { kind: 'rate_limited', retryAfterMs: 60_000 });
    const cancelled = await store.abandon(claim);
    expect(cancelled.phase).toBe('cancelled');
    expect(await store.claim(claim)).toBeNull();
    expect(
      (
        await postgres.admin.query(
          `SELECT state FROM ${table('github_publications')} WHERE id=$1`,
          [claim.publicationId],
        )
      ).rows[0]?.state,
    ).toBe('failed');
    const epoch = (
      await postgres.admin.query<{ lease_epoch: string }>(
        `SELECT lease_epoch FROM ${table('check_publication_dispatch')} WHERE publication_id=$1`,
        [claim.publicationId],
      )
    ).rows[0]!.lease_epoch;
    expect(BigInt(epoch)).toBe(BigInt(claim.epoch) + 1n);
  });
  it('does not cancel an active sender when abandon races with its lease', async () => {
    const { claim } = await claimed();
    expect(await store.abandon(claim)).toMatchObject({ phase: 'sending' });
    await store.finish(claim, { kind: 'uncertain' });
    expect((await store.abandon(claim)).phase).toBe('cancelled');
  });
  it('leaves published and already cancelled terminal evidence unchanged on repeated abandon', async () => {
    const { input, claim } = await claimed();
    await store.finish(claim, {
      kind: 'published',
      remoteId: 98,
      remoteUrl: 'https://github.com/fixture/repo/runs/98',
    });
    const published = await store.prepare(input);
    expect(await store.abandon(claim)).toEqual(published);
    const other = await prepared();
    const options = { tenantId: other.input.tenantId, publicationId: other.intent.publicationId };
    const cancelled = await store.abandon(options);
    expect(await store.abandon(options)).toEqual(cancelled);
  });
  it('fails closed before a bigint fencing epoch could overflow', async () => {
    const { input, intent } = await prepared();
    await postgres.admin.query(
      `UPDATE ${table('check_publication_dispatch')} SET lease_epoch=9223372036854775807 WHERE publication_id=$1`,
      [intent.publicationId],
    );
    await expect(
      store.claim({ tenantId: input.tenantId, publicationId: intent.publicationId }),
    ).rejects.toBeDefined();
    await expect(
      store.abandon({ tenantId: input.tenantId, publicationId: intent.publicationId }),
    ).rejects.toBeDefined();
    expect((await store.read({ ...input, publicationId: intent.publicationId })).phase).toBe(
      'prepared',
    );
  });
  it('does not let a modified claim convert reconciliation into another create', async () => {
    const { claim } = await claimed();
    await expire(claim);
    const recovered = (await store.claim(claim))!;
    await expect(
      store.finish({ ...recovered, permitsCreate: true }, { kind: 'not_sent', retryAfterMs: 1000 }),
    ).rejects.toBeDefined();
    expect((await store.read(claim)).phase).toBe('sending');
  });
  it('records confirmed remote acceptance, publication and completed check atomically', async () => {
    const { input, claim } = await claimed();
    await store.finish(claim, {
      kind: 'published',
      remoteId: 91,
      remoteUrl: 'https://github.com/fixture/repo/runs/91',
    });
    expect(await store.prepare(input)).toMatchObject({ phase: 'published', remoteId: 91 });
    const rows = await postgres.admin.query(
      `SELECT p.state,c.status,c.conclusion,c.external_check_id FROM ${table('github_publications')} p JOIN ${table('review_checks')} c ON c.publication_id=p.id WHERE p.id=$1`,
      [claim.publicationId],
    );
    expect(rows.rows).toEqual([
      { state: 'published', status: 'completed', conclusion: 'success', external_check_id: '91' },
    ]);
    expect(await store.claim(claim)).toBeNull();
  });
  it('rechecks current operator authority and permits a no-network stale disposition after suspension', async () => {
    const { input, intent } = await prepared();
    await postgres.admin.query(
      `UPDATE ${table('installations')} SET suspended_at=clock_timestamp() WHERE id=$1`,
      [input.install],
    );
    expect(await store.prepare(input)).toEqual(intent);
    const claim = (await store.claim({ ...input, publicationId: intent.publicationId }))!;
    expect(claim.authorityValid).toBe(false);
    await store.finish(claim, { kind: 'stale' });
    expect((await store.read(claim)).phase).toBe('stale');
  });
  it('cannot report publication if PostgreSQL silently rolls back an aborted commit', async () => {
    const { claim } = await claimed();
    const aborted: TenantDatabase = {
      close: async () => {},
      transaction: (tenant, operation, signal) =>
        database.transaction(
          tenant,
          async (q) => {
            const result = await operation(q);
            try {
              await q.query('SELECT 1/0');
            } catch {
              /* PostgreSQL remains aborted until COMMIT. */
            }
            return result;
          },
          signal,
        ),
    };
    await expect(
      createCheckPublicationStore(aborted).finish(claim, {
        kind: 'published',
        remoteId: 92,
        remoteUrl: 'https://github.com/fixture/repo/runs/92',
      }),
    ).rejects.toBeDefined();
    expect((await store.read(claim)).phase).toBe('sending');
    expect(
      (
        await postgres.admin.query(
          `SELECT state FROM ${table('github_publications')} WHERE id=$1`,
          [claim.publicationId],
        )
      ).rows[0]?.state,
    ).toBe('pending');
  });
  it('refuses to overwrite an existing unrelated remote check record', async () => {
    const { claim } = await claimed();
    await postgres.admin.query(
      `INSERT INTO ${table('review_checks')}(tenant_id,review_run_id,name,head_sha,status,external_check_id) VALUES($1,$2,'CompleteTech Review',$3,'queued','other-app-check')`,
      [claim.tenantId, claim.runId, headSha],
    );
    await expect(
      store.finish(claim, {
        kind: 'published',
        remoteId: 93,
        remoteUrl: 'https://github.com/fixture/repo/runs/93',
      }),
    ).rejects.toBeDefined();
    expect((await store.read(claim)).phase).toBe('sending');
    expect(
      (
        await postgres.admin.query(
          `SELECT external_check_id FROM ${table('review_checks')} WHERE review_run_id=$1`,
          [claim.runId],
        )
      ).rows[0]?.external_check_id,
    ).toBe('other-app-check');
  });
  it('rejects a publication row whose durable payload changed outside its dispatch', async () => {
    const { claim } = await claimed();
    await postgres.admin.query(
      `UPDATE ${table('github_publications')} SET payload='{}' WHERE id=$1`,
      [claim.publicationId],
    );
    await expect(
      store.finish(claim, {
        kind: 'published',
        remoteId: 94,
        remoteUrl: 'https://github.com/fixture/repo/runs/94',
      }),
    ).rejects.toMatchObject({ name: 'TenantDatabaseError', reason: 'unavailable' });
    expect((await store.read(claim)).phase).toBe('sending');
  });
  it('preserves immutable routing/payload and send evidence against mutation and deletion', async () => {
    const { claim } = await claimed();
    await expect(
      postgres.admin.query(
        `UPDATE ${table('check_publication_dispatch')} SET payload='{}' WHERE publication_id=$1`,
        [claim.publicationId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      postgres.admin.query(
        `DELETE FROM ${table('check_publication_dispatch')} WHERE publication_id=$1`,
        [claim.publicationId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
  it('rejects unsupported URL credentials and malformed identifiers before entering the database', async () => {
    const input = await seed();
    await expect(
      store.prepare({ ...input, detailsUrl: 'https://user:secret@dashboard.example' }),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    await expect(store.prepare({ ...input, tenantId: 'not-a-tenant' })).rejects.toMatchObject({
      reason: 'invalid_input',
    });
  });
});
