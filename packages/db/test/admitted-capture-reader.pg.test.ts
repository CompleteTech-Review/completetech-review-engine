import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  openAdmittedCaptureReader,
  openReplayAdmittedCaptureReader,
  type AdmittedCaptureReader,
} from '../src/admitted-capture-reader.js';
import { openCommitSnapshotStore } from '../src/commit-snapshot-store.js';
import { startSnapshotAdmissionFixture } from './support/snapshot-admission-fixture.js';
import { finalizeAdmittedReaderFixture } from './support/admitted-reader-finalizers.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
describe.skipIf(!enabled)('admitted capture reader with restricted PostgreSQL role', () => {
  let fixture: Awaited<ReturnType<typeof startSnapshotAdmissionFixture>>;
  let reader: AdmittedCaptureReader;
  let replayReader: AdmittedCaptureReader;
  let tenantId: string, runId: string, snapshotId: string, document: string, hash: string;
  let seeded: Awaited<ReturnType<typeof fixture.seedBinding>>;
  const head = 'a'.repeat(40);
  beforeAll(async () => {
    fixture = await startSnapshotAdmissionFixture();
    seeded = await fixture.seedBinding();
    tenantId = seeded.tenantId;
    const source = 'export const value = "é";\n';
    const bytes = Buffer.from(source);
    const capture = {
      schemaVersion: 1,
      app: 'review',
      installationId: seeded.githubInstallationId,
      repositoryId: seeded.githubRepositoryId,
      owner: seeded.owner,
      repo: seeded.repo,
      pullNumber: 7,
      headSha: head,
      baseSha: 'b'.repeat(40),
      mergeBaseSha: 'c'.repeat(40),
      files: [
        {
          filename: 'src/a.ts',
          status: 'added',
          sha: createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'),
          additions: 1,
          deletions: 0,
          changes: 1,
          content: source,
        },
      ],
      diff: 'diff fixture\n',
    };
    document = JSON.stringify(capture);
    hash = createHash('sha256').update(document).digest('hex');
    const receipt = await openCommitSnapshotStore(fixture.database).admit(
      {
        tenantId,
        repositoryId: seeded.repositoryId,
        app: 'review',
        pullNumber: 7,
        expectedHeadSha: head,
      },
      async () => ({
        snapshot: { ...capture, contentHash: hash },
        pullRequest: {
          title: 'Fixture',
          authorLogin: 'author',
          baseRef: 'main',
          headRef: 'topic',
          state: 'open',
        },
      }),
    );
    runId = receipt.runId;
    snapshotId = receipt.snapshotId;
    const password = randomUUID();
    await fixture.postgres.admin.query(`CREATE ROLE capture_reader LOGIN PASSWORD '${password}'`);
    await fixture.postgres.admin.query(
      `GRANT USAGE ON SCHEMA "${fixture.schema}" TO capture_reader`,
    );
    for (const table of [
      'review_runs',
      'commit_snapshots',
      'pull_requests',
      'repositories',
      'repository_installation_bindings',
      'installations',
      'review_execution_evidence',
      'shared_context_artifacts',
    ])
      await fixture.postgres.admin.query(
        `GRANT SELECT ON ${fixture.table(table)} TO capture_reader`,
      );
    const url = new URL('postgresql://localhost/postgres');
    url.username = 'capture_reader';
    url.password = password;
    url.searchParams.set('host', String(fixture.postgres.worker.options.host));
    url.searchParams.set('port', String(fixture.postgres.worker.options.port));
    const options = { connectionString: url.toString(), schema: fixture.schema };
    reader = await openAdmittedCaptureReader(options);
    replayReader = await openReplayAdmittedCaptureReader(options);
  });
  afterAll(async () => {
    await finalizeAdmittedReaderFixture(undefined, [
      async () => {
        await reader?.close();
        await replayReader?.close();
      },
      async () => {
        await fixture?.close();
      },
    ]);
  });
  it('returns the admitted bytes and real lineage under a nonowner SELECT-only role', async () => {
    await expect(
      reader.read({ tenantId, runId, expectedHeadSha: head }, AbortSignal.abort()),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    const actual = await reader.read({ tenantId, runId, expectedHeadSha: head });
    expect(actual.capture).toMatchObject({
      tenantId,
      runId,
      snapshotId,
      headSha: head,
      document,
      contentHash: hash,
    });
    expect(actual.binding).toEqual({
      tenantId,
      runId,
      snapshotId,
      repositoryId: seeded.repositoryId,
      pullNumber: 7,
      headSha: head,
      app: 'review',
      installationId: seeded.installationId,
      githubAppId: seeded.githubAppId,
      githubInstallationId: seeded.githubInstallationId,
      githubRepositoryId: seeded.githubRepositoryId,
      owner: seeded.owner,
      repo: seeded.repo,
    });
    expect(actual.capture).toEqual({
      tenantId,
      runId,
      snapshotId,
      repositoryId: seeded.repositoryId,
      pullNumber: 7,
      headSha: head,
      app: 'review',
      installationId: seeded.installationId,
      githubAppId: seeded.githubAppId,
      document,
      contentHash: hash,
    });
    expect(Object.isFrozen(actual)).toBe(true);
    for (const table of [
      'review_runs',
      'commit_snapshots',
      'pull_requests',
      'repositories',
      'repository_installation_bindings',
      'installations',
    ]) {
      const r = await fixture.postgres.admin.query<{ readable: boolean; writable: boolean }>(
        "SELECT has_table_privilege($1,$2,'SELECT') AS readable, has_table_privilege($1,$2,'INSERT,UPDATE,DELETE,TRUNCATE') AS writable",
        ['capture_reader', fixture.table(table)],
      );
      expect(r.rows[0]).toEqual({ readable: true, writable: false });
    }
  });
  it('returns not_ready for a legacy snapshot without capture bytes', async () => {
    const legacyHead = 'e'.repeat(40),
      legacySnapshot = randomUUID(),
      legacyRun = randomUUID();
    const admin = fixture.postgres.admin;
    const pr = await admin.query<{ id: string }>(
      `SELECT id FROM ${fixture.table('pull_requests')} WHERE tenant_id=$1 AND repository_id=$2 AND github_pr_number=7`,
      [tenantId, seeded.repositoryId],
    );
    const prId = pr.rows[0]!.id;
    await admin.query(
      `INSERT INTO ${fixture.table('commit_snapshots')}(id,tenant_id,repository_id,pull_request_id,head_sha) VALUES($1,$2,$3,$4,$5)`,
      [legacySnapshot, tenantId, seeded.repositoryId, prId, legacyHead],
    );
    await admin.query(
      `INSERT INTO ${fixture.table('review_runs')}(id,tenant_id,repository_id,pull_request_id,commit_snapshot_id,head_sha) VALUES($1,$2,$3,$4,$5,$6)`,
      [legacyRun, tenantId, seeded.repositoryId, prId, legacySnapshot, legacyHead],
    );
    await expect(
      reader.read({ tenantId, runId: legacyRun, expectedHeadSha: legacyHead }),
    ).rejects.toMatchObject({ reason: 'not_ready' });
  });
  it('rejects an actual admitted capture under the planner namespace', async () => {
    const planner = await fixture.seedBinding({ app: 'planner' });
    const capture = {
      schemaVersion: 1,
      app: 'planner' as const,
      installationId: planner.githubInstallationId,
      repositoryId: planner.githubRepositoryId,
      owner: planner.owner,
      repo: planner.repo,
      pullNumber: 9,
      headSha: head,
      baseSha: 'b'.repeat(40),
      mergeBaseSha: 'c'.repeat(40),
      files: [],
      diff: '',
    };
    const digest = createHash('sha256').update(JSON.stringify(capture)).digest('hex');
    const receipt = await openCommitSnapshotStore(fixture.database).admit(
      {
        tenantId: planner.tenantId,
        repositoryId: planner.repositoryId,
        app: 'planner',
        pullNumber: 9,
        expectedHeadSha: head,
      },
      async () => ({
        snapshot: { ...capture, contentHash: digest },
        pullRequest: {
          title: 'Fixture',
          authorLogin: 'author',
          baseRef: 'main',
          headRef: 'topic',
          state: 'open',
        },
      }),
    );
    await expect(
      reader.read({ tenantId: planner.tenantId, runId: receipt.runId, expectedHeadSha: head }),
    ).rejects.toMatchObject({ reason: 'not_ready' });
  });
  it('rejects closed PRs, archived repositories, suspended installations and removed binding', async () => {
    const admin = fixture.postgres.admin;
    const expectNotReady = () =>
      expect(reader.read({ tenantId, runId, expectedHeadSha: head })).rejects.toMatchObject({
        reason: 'not_ready',
      });
    const scenarios: readonly [string, string, readonly unknown[]][] = [
      [
        `UPDATE ${fixture.table('pull_requests')} SET state='closed' WHERE tenant_id=$1 AND github_pr_number=7`,
        `UPDATE ${fixture.table('pull_requests')} SET state='open' WHERE tenant_id=$1 AND github_pr_number=7`,
        [tenantId],
      ],
      [
        `UPDATE ${fixture.table('repositories')} SET archived=true WHERE id=$1`,
        `UPDATE ${fixture.table('repositories')} SET archived=false WHERE id=$1`,
        [seeded.repositoryId],
      ],
      [
        `UPDATE ${fixture.table('installations')} SET suspended_at=now() WHERE id=$1`,
        `UPDATE ${fixture.table('installations')} SET suspended_at=NULL WHERE id=$1`,
        [seeded.installationId],
      ],
      [
        `DELETE FROM ${fixture.table('repository_installation_bindings')} WHERE tenant_id=$1 AND repository_id=$2 AND app_namespace='review'`,
        `INSERT INTO ${fixture.table('repository_installation_bindings')}(tenant_id,repository_id,installation_id,organization_id,app_namespace,github_app_id) VALUES($1,$2,'${seeded.installationId}','${seeded.organizationId}','review',${seeded.githubAppId})`,
        [tenantId, seeded.repositoryId],
      ],
    ];
    for (const [alter, restore, parameters] of scenarios) {
      await admin.query(alter, [...parameters]);
      try {
        await expectNotReady();
      } finally {
        await admin.query(restore, [...parameters]);
      }
    }
  });
  it('does not reveal a different tenant or head and excludes terminal states', async () => {
    await expect(
      reader.read({ tenantId: randomUUID(), runId, expectedHeadSha: head }),
    ).rejects.toMatchObject({ reason: 'not_ready' });
    await expect(
      reader.read({ tenantId, runId, expectedHeadSha: 'd'.repeat(40) }),
    ).rejects.toMatchObject({ reason: 'not_ready' });
    await fixture.postgres.admin.query(
      `UPDATE ${fixture.table('review_runs')} SET status='completed' WHERE id=$1`,
      [runId],
    );
    await expect(reader.read({ tenantId, runId, expectedHeadSha: head })).rejects.toMatchObject({
      reason: 'not_ready',
    });
  });
  it('permits explicit terminal replay only with matching retained receipt and context under current authority', async () => {
    const request = { tenantId, runId, expectedHeadSha: head };
    const admin = fixture.postgres.admin;
    const expectNotReady = () =>
      expect(replayReader.read(request)).rejects.toMatchObject({ reason: 'not_ready' });
    await expectNotReady();
    const id = randomUUID();
    const digest = 'a'.repeat(64);
    await admin.query(
      `INSERT INTO ${fixture.table('context_snapshots')}(id,tenant_id,review_run_id,head_sha,content_hash) VALUES($1,$2,$3,$4,$5)`,
      [id, tenantId, runId, head, digest],
    );
    await admin.query(
      `INSERT INTO ${fixture.table('shared_context_artifacts')}(tenant_id,review_run_id,head_sha,context_snapshot_id,content_hash,byte_length,expires_at,ciphertext) VALUES($1,$2,$3,$4,$5,1,'2099-01-01',decode('01','hex'))`,
      [tenantId, runId, head, id, digest],
    );
    await expectNotReady();
    await admin.query(
      `INSERT INTO ${fixture.table('review_execution_evidence')}(tenant_id,review_run_id,head_sha,input_digest,configuration_digest,evidence_digest,input_document,configuration,outcome,execution_status,decision) VALUES($1,$2,$3,$4,$4,$4,'{}','{}','{"status":"completed","decision":"non_blocking"}','completed','non_blocking')`,
      [tenantId, runId, head, digest],
    );
    await expectNotReady(); // terminal decision does not yet match receipt
    await admin.query(
      `UPDATE ${fixture.table('review_runs')} SET decision='non_blocking' WHERE id=$1`,
      [runId],
    );
    expect((await replayReader.read(request)).capture.contentHash).toBe(hash);
    await expect(reader.read(request)).rejects.toMatchObject({ reason: 'not_ready' });
    await expect(replayReader.read({ ...request, tenantId: randomUUID() })).rejects.toMatchObject({
      reason: 'not_ready',
    });
    await expect(
      replayReader.read({ ...request, expectedHeadSha: 'd'.repeat(40) }),
    ).rejects.toMatchObject({ reason: 'not_ready' });
    await admin.query(
      `UPDATE ${fixture.table('installations')} SET suspended_at=now() WHERE id=$1`,
      [seeded.installationId],
    );
    try {
      await expectNotReady();
    } finally {
      await admin.query(
        `UPDATE ${fixture.table('installations')} SET suspended_at=NULL WHERE id=$1`,
        [seeded.installationId],
      );
    }
  });
});
