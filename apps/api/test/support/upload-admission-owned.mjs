import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Buffer } from 'node:buffer';
import process from 'node:process';
import { URL } from 'node:url';
import Fastify from 'fastify';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { openEvidenceUploadAdmissionStore } from '@ctr/db';
import { createEvidenceRuntime } from '@ctr/evidence';
import {
  ACTIONS_ISSUER,
  EVIDENCE_AUDIENCE,
  registerEvidenceUploads,
} from '../../src/evidence-upload.ts';
import { startSnapshotAdmissionFixture } from '../../../../packages/db/test/support/snapshot-admission-fixture.ts';

const fixture = await startSnapshotAdmissionFixture();
const stores = [];
const apps = [];
try {
  const binding = await fixture.seedBinding();
  const foreign = await fixture.seedBinding();
  const run = randomUUID();
  const secondRun = randomUUID();
  const foreignRun = randomUUID();
  const pull = randomUUID();
  const foreignPull = randomUUID();
  const snapshot = randomUUID();
  const secondSnapshot = randomUUID();
  const foreignSnapshot = randomUUID();
  const head = 'a'.repeat(40);
  const secondHead = 'd'.repeat(40);
  const foreignHead = 'e'.repeat(40);
  const workflow = 'b'.repeat(40);
  const foreignWorkflow = 'f'.repeat(40);
  const workflowRef = 'approved/workflow@refs/heads/main';
  const table = fixture.table;
  const ownerQuery = async (sql, values, tenantId = binding.tenantId) => {
    const client = await fixture.postgres.worker.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
      await client.query(sql, values);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  };
  await fixture.postgres.admin.query(
    `INSERT INTO ${table('pull_requests')}(id,tenant_id,repository_id,github_pr_number,title,author_login,base_ref,head_ref,state) VALUES($1,$2,$3,1,'test','author','main','branch','open')`,
    [pull, binding.tenantId, binding.repositoryId],
  );
  await fixture.postgres.admin.query(
    `INSERT INTO ${table('commit_snapshots')}(id,tenant_id,repository_id,pull_request_id,head_sha) VALUES($1,$2,$3,$4,$5)`,
    [snapshot, binding.tenantId, binding.repositoryId, pull, head],
  );
  await fixture.postgres.admin.query(
    `INSERT INTO ${table('commit_snapshots')}(id,tenant_id,repository_id,pull_request_id,head_sha) VALUES($1,$2,$3,$4,$5)`,
    [secondSnapshot, binding.tenantId, binding.repositoryId, pull, secondHead],
  );
  await fixture.postgres.admin.query(
    `INSERT INTO ${table('review_runs')}(id,tenant_id,repository_id,pull_request_id,commit_snapshot_id,head_sha) VALUES($1,$2,$3,$4,$5,$6)`,
    [run, binding.tenantId, binding.repositoryId, pull, snapshot, head],
  );
  await fixture.postgres.admin.query(
    `INSERT INTO ${table('review_runs')}(id,tenant_id,repository_id,pull_request_id,commit_snapshot_id,head_sha) VALUES($1,$2,$3,$4,$5,$6)`,
    [secondRun, binding.tenantId, binding.repositoryId, pull, secondSnapshot, secondHead],
  );
  await fixture.postgres.admin.query(
    `INSERT INTO ${table('pull_requests')}(id,tenant_id,repository_id,github_pr_number,title,author_login,base_ref,head_ref,state) VALUES($1,$2,$3,1,'test','author','main','branch','open')`,
    [foreignPull, foreign.tenantId, foreign.repositoryId],
  );
  await fixture.postgres.admin.query(
    `INSERT INTO ${table('commit_snapshots')}(id,tenant_id,repository_id,pull_request_id,head_sha) VALUES($1,$2,$3,$4,$5)`,
    [foreignSnapshot, foreign.tenantId, foreign.repositoryId, foreignPull, foreignHead],
  );
  await fixture.postgres.admin.query(
    `INSERT INTO ${table('review_runs')}(id,tenant_id,repository_id,pull_request_id,commit_snapshot_id,head_sha) VALUES($1,$2,$3,$4,$5,$6)`,
    [foreignRun, foreign.tenantId, foreign.repositoryId, foreignPull, foreignSnapshot, foreignHead],
  );
  await ownerQuery(
    `INSERT INTO ${table('installation_lifecycle_state')}(tenant_id,installation_id,revision,state) VALUES($1,$2,1,'active')`,
    [binding.tenantId, binding.installationId],
  );
  await ownerQuery(
    `INSERT INTO ${table('installation_lifecycle_state')}(tenant_id,installation_id,revision,state) VALUES($1,$2,1,'active')`,
    [foreign.tenantId, foreign.installationId],
    foreign.tenantId,
  );
  const password = randomUUID();
  await fixture.postgres.admin.query(
    `CREATE ROLE upload_admission_service LOGIN PASSWORD '${password}'`,
  );
  await fixture.postgres.admin.query(
    `GRANT USAGE ON SCHEMA "${fixture.schema}" TO upload_admission_service`,
  );
  await fixture.postgres.admin.query(
    `GRANT EXECUTE ON FUNCTION "${fixture.schema}".evidence_upload_consume(uuid,jsonb) TO upload_admission_service`,
  );
  await ownerQuery(
    `INSERT INTO ${table('evidence_upload_admission_roles')}(tenant_id,role_oid,role_name,enabled) SELECT $1,oid,rolname,true FROM pg_roles WHERE rolname='upload_admission_service'`,
    [binding.tenantId],
  );
  const foreignOwner = await fixture.postgres.worker.connect();
  try {
    await foreignOwner.query('BEGIN');
    await foreignOwner.query("SELECT set_config('app.tenant_id',$1,true)", [foreign.tenantId]);
    await foreignOwner.query(
      `INSERT INTO ${table('evidence_upload_admission_roles')}(tenant_id,role_oid,role_name,enabled) SELECT $1,oid,rolname,true FROM pg_roles WHERE rolname='upload_admission_service'`,
      [foreign.tenantId],
    );
    await foreignOwner.query('COMMIT');
  } catch (error) {
    await foreignOwner.query('ROLLBACK');
    throw error;
  } finally {
    foreignOwner.release();
  }
  await ownerQuery(
    `INSERT INTO ${table('evidence_upload_approvals')}(tenant_id,review_run_id,installation_id,repository_id,head_sha,workflow_ref,workflow_sha,github_run_id,github_run_attempt,tool_name,tool_version,tier,expires_at,enabled) VALUES($1,$2,$3,$4,$5,$6,$7,'123','1','scanner','1',1,now()+interval '1 hour',true)`,
    [
      binding.tenantId,
      run,
      binding.installationId,
      binding.repositoryId,
      head,
      workflowRef,
      workflow,
    ],
  );
  await ownerQuery(
    `INSERT INTO ${table('evidence_upload_approvals')}(tenant_id,review_run_id,installation_id,repository_id,head_sha,workflow_ref,workflow_sha,github_run_id,github_run_attempt,tool_name,tool_version,tier,expires_at,enabled) VALUES($1,$2,$3,$4,$5,$6,$7,'456','1','scanner','1',1,now()+interval '1 hour',true)`,
    [
      foreign.tenantId,
      foreignRun,
      foreign.installationId,
      foreign.repositoryId,
      foreignHead,
      workflowRef,
      foreignWorkflow,
    ],
    foreign.tenantId,
  );
  await ownerQuery(
    `INSERT INTO ${table('evidence_upload_approvals')}(tenant_id,review_run_id,installation_id,repository_id,head_sha,workflow_ref,workflow_sha,github_run_id,github_run_attempt,tool_name,tool_version,tier,expires_at,enabled) VALUES($1,$2,$3,$4,$5,$6,$7,'123','1','scanner','1',1,now()+interval '1 hour',true)`,
    [
      binding.tenantId,
      secondRun,
      binding.installationId,
      binding.repositoryId,
      secondHead,
      workflowRef,
      workflow,
    ],
  );
  const url = new URL(fixture.serviceConnectionString);
  url.username = 'upload_admission_service';
  url.password = password;
  const routes = [binding, foreign].map((b) => ({
    repositoryId: String(b.githubRepositoryId),
    tenantId: b.tenantId,
  }));
  for (let i = 0; i < 2; i++)
    stores.push(
      openEvidenceUploadAdmissionStore(
        { connectionString: url.toString(), schema: fixture.schema },
        routes,
      ),
    );

  const pair = await generateKeyPair('RS256');
  const jwks = JSON.stringify({
    keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'fixture', alg: 'RS256', use: 'sig' }],
  });
  const token = (changes = {}, b = binding, sha = head, pinnedWorkflow = workflow) =>
    new SignJWT({
      repository: `${b.owner}/${b.repo}`,
      repository_id: String(b.githubRepositoryId),
      repository_owner_id: String(b.githubRepositoryId - 1000),
      workflow_ref: workflowRef,
      workflow_sha: pinnedWorkflow,
      event_name: 'push',
      sha,
      run_id: b === binding ? '123' : '456',
      run_attempt: '1',
      ...changes,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'fixture' })
      .setIssuer(ACTIONS_ISSUER)
      .setAudience(EVIDENCE_AUDIENCE)
      .setSubject('fixture')
      .setIssuedAt()
      .setExpirationTime('5m')
      .setJti(randomUUID())
      .sign(pair.privateKey);
  const rows = new Map();
  const objects = new Map();
  const runtime = createEvidenceRuntime({
    metadata: {
      reserve: async (reservation) => {
        const row = { ...reservation, status: 'pending', cipherDigest: null };
        rows.set(reservation.artifactId, row);
        return row;
      },
      find: async (key) => rows.get(key.artifactId),
      finalize: async (key, cipherDigest) => {
        const row = { ...rows.get(key.artifactId), status: 'ready', cipherDigest };
        rows.set(key.artifactId, row);
        return row;
      },
    },
    objects: {
      putIfAbsent: async (key, value) => {
        objects.set(key, value);
        return 'created';
      },
      read: async (key) => objects.get(key),
    },
    keys: {
      generate: async () => ({
        plaintext: Buffer.alloc(32, 1),
        wrapped: Buffer.from('wrapped'),
        keyId: 'test',
      }),
      unwrap: async () => Buffer.alloc(32, 1),
    },
    capabilityKey: Buffer.alloc(32, 2),
    downloadOrigin: 'https://example.test',
  });
  for (const admission of stores) {
    const app = Fastify();
    apps.push(app);
    registerEvidenceUploads(app, {
      admission,
      runtime,
      fetch: async () => new globalThis.Response(jwks, { status: 200 }),
    });
  }
  const sarif = Buffer.from(
    JSON.stringify({
      version: '2.1.0',
      runs: [{ tool: { driver: { name: 'scanner', version: '1' } }, results: [] }],
    }),
  ).toString('base64');
  const post = (app, signed, artifactId = randomUUID(), reviewRunId = run) =>
    app.inject({
      method: 'POST',
      url: '/evidence/uploads',
      headers: { authorization: `Bearer ${signed}` },
      payload: { reviewRunId, artifactId, sarif },
    });
  const signed = await token({}, binding, head);
  const artifact = randomUUID();
  assert.equal((await post(apps[0], signed, artifact)).statusCode, 201);
  assert.deepEqual(
    {
      tenantId: rows.get(artifact).tenantId,
      reviewRunId: rows.get(artifact).reviewRunId,
      headSha: rows.get(artifact).headSha,
      status: rows.get(artifact).status,
    },
    { tenantId: binding.tenantId, reviewRunId: run, headSha: head, status: 'ready' },
  );
  assert.equal(objects.size, 1);
  assert.equal((await post(apps[1], signed)).statusCode, 403);
  assert.equal((await post(apps[0], await token({ sha: 'c'.repeat(40) }))).statusCode, 403);
  assert.equal((await post(apps[0], await token({ repository: 'other/repo' }))).statusCode, 403);
  assert.equal((await post(apps[0], 'invalid.token.value')).statusCode, 401);
  assert.equal(
    (
      await post(
        apps[1],
        await token(
          {
            repository: `${foreign.owner}/${foreign.repo}`,
            repository_id: String(foreign.githubRepositoryId),
            repository_owner_id: String(foreign.githubRepositoryId - 1000),
          },
          foreign,
          foreignHead,
          foreignWorkflow,
        ),
      )
    ).statusCode,
    403,
  );
  // Cross signed SHA and requested review run in each direction.
  assert.equal(
    (await post(apps[0], await token({ sha: secondHead }), randomUUID(), run)).statusCode,
    403,
  );
  assert.equal(
    (await post(apps[1], await token({ sha: head }), randomUUID(), secondRun)).statusCode,
    403,
  );
  assert.equal(rows.size, 1);
  assert.equal(objects.size, 1);
  const afterDenials = await fixture.postgres.admin.query(
    `SELECT count(*)::int AS n FROM ${table('evidence_upload_receipts')}`,
  );
  assert.equal(afterDenials.rows[0].n, 1);
  // Correctly paired second run persists only under its expected tenant, run and head.
  const secondArtifact = randomUUID();
  assert.equal(
    (await post(apps[1], await token({ sha: secondHead }), secondArtifact, secondRun)).statusCode,
    201,
  );
  assert.deepEqual(
    {
      tenantId: rows.get(artifact).tenantId,
      reviewRunId: rows.get(artifact).reviewRunId,
      headSha: rows.get(artifact).headSha,
      status: rows.get(artifact).status,
    },
    { tenantId: binding.tenantId, reviewRunId: run, headSha: head, status: 'ready' },
  );
  assert.deepEqual(
    {
      tenantId: rows.get(secondArtifact).tenantId,
      reviewRunId: rows.get(secondArtifact).reviewRunId,
      headSha: rows.get(secondArtifact).headSha,
      status: rows.get(secondArtifact).status,
    },
    { tenantId: binding.tenantId, reviewRunId: secondRun, headSha: secondHead, status: 'ready' },
  );
  assert.equal(rows.size, 2);
  assert.equal(objects.size, 2);
  const afterPaired = await fixture.postgres.admin.query(
    `SELECT count(*)::int AS n FROM ${table('evidence_upload_receipts')}`,
  );
  assert.equal(afterPaired.rows[0].n, 2);
  // Revoking the earlier approval rejects a fresh matching request for that run.
  await ownerQuery(
    `UPDATE ${table('evidence_upload_approvals')} SET enabled=false WHERE tenant_id=$1 AND review_run_id=$2`,
    [binding.tenantId, run],
  );
  assert.equal(
    (await post(apps[0], await token({ sha: head }), randomUUID(), run)).statusCode,
    403,
  );
  assert.equal(rows.size, 2);
  assert.equal(objects.size, 2);
  const afterRevoke = await fixture.postgres.admin.query(
    `SELECT count(*)::int AS n FROM ${table('evidence_upload_receipts')}`,
  );
  assert.equal(afterRevoke.rows[0].n, 2);
  // Suspending the installation rejects otherwise matching inputs for the active approval.
  await ownerQuery(
    `UPDATE ${table('installation_lifecycle_state')} SET revision=2, state='suspended' WHERE tenant_id=$1 AND installation_id=$2`,
    [binding.tenantId, binding.installationId],
  );
  assert.equal(
    (await post(apps[1], await token({ sha: secondHead }), randomUUID(), secondRun)).statusCode,
    403,
  );
  assert.equal(rows.size, 2);
  assert.equal(objects.size, 2);
  const afterSuspend = await fixture.postgres.admin.query(
    `SELECT count(*)::int AS n FROM ${table('evidence_upload_receipts')}`,
  );
  assert.equal(afterSuspend.rows[0].n, 2);
  // Restore the first installation before exercising independent quotas.
  await ownerQuery(
    `UPDATE ${table('installation_lifecycle_state')} SET revision=3, state='active' WHERE tenant_id=$1 AND installation_id=$2`,
    [binding.tenantId, binding.installationId],
  );
  // The first installation has 58 admissions left; the second has its own full allowance.
  const firstTokens = await Promise.all(
    Array.from({ length: 58 }, () => token({}, binding, secondHead)),
  );
  const secondTokens = await Promise.all(
    Array.from({ length: 60 }, () => token({}, foreign, foreignHead, foreignWorkflow)),
  );
  const interleaved = [];
  for (let i = 0; i < 60; i++) {
    if (i < firstTokens.length) interleaved.push({ jwt: firstTokens[i], binding, run: secondRun });
    interleaved.push({ jwt: secondTokens[i], binding: foreign, run: foreignRun });
  }
  const burstStatuses = [];
  for (let start = 0; start < interleaved.length; start += 15) {
    burstStatuses.push(
      ...(await Promise.all(
        interleaved
          .slice(start, start + 15)
          .map(
            async ({ jwt, run: targetRun }, i) =>
              (await post(apps[(start + i) % 2], jwt, randomUUID(), targetRun)).statusCode,
          ),
      )),
    );
  }
  assert.equal(burstStatuses.filter((status) => status === 201).length, 118);
  assert.equal(burstStatuses.filter((status) => status === 429).length, 0);
  const beforeDenied = { rows: rows.size, objects: objects.size };
  assert.equal(
    (await post(apps[0], await token({}, binding, secondHead), randomUUID(), secondRun)).statusCode,
    429,
  );
  assert.equal(
    (
      await post(
        apps[1],
        await token({}, foreign, foreignHead, foreignWorkflow),
        randomUUID(),
        foreignRun,
      )
    ).statusCode,
    201,
  );
  assert.equal(rows.size, beforeDenied.rows + 1);
  assert.equal(objects.size, beforeDenied.objects + 1);
  const receipts = await fixture.postgres.admin.query(
    `SELECT installation_id, count(*)::int AS n FROM ${table('evidence_upload_receipts')} GROUP BY installation_id ORDER BY installation_id`,
  );
  assert.deepEqual(
    Object.fromEntries(receipts.rows.map(({ installation_id, n }) => [installation_id, n])),
    { [binding.installationId]: 60, [foreign.installationId]: 61 },
  );
  assert.equal(rows.size, 121);
  assert.equal(objects.size, 121);
  process.stdout.write(
    'owned upload integration passed: signed admission, head matrix, revocation, suspension, mismatch, replay, per-installation quota isolation and 121 encrypted artifacts\n',
  );
} finally {
  try {
    await Promise.all(apps.map((app) => app.close()));
    await Promise.all(stores.map((store) => store.close()));
  } finally {
    await fixture.close();
  }
}
