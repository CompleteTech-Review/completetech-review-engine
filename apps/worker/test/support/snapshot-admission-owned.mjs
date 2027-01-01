import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFile } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, verify } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, URL } from 'node:url';
import { promisify } from 'node:util';
import { loadBillingFixtures } from '../../../../packages/db/src/fixtures/billing-loader.ts';
import { fixtureId } from '../../../../packages/db/src/fixtures/billing-scenarios.ts';
import { startWorkflowHandoffFixture } from '../../../../packages/db/test/support/workflow-handoff-fixture.ts';
import { openInstallationControlDatabase } from '../../../../packages/db/src/installation-lifecycle.ts';
import { openCommitSnapshotStore } from '../../../../packages/db/src/commit-snapshot-store.ts';
import { openTenantDatabase } from '../../../../packages/db/src/tenant-database.ts';
import { openReplayAdmittedCaptureReader } from '../../../../packages/db/src/admitted-capture-reader.ts';
import { createLocalSharedContext } from '../../src/shared-context.ts';
import { readReviewReadinessInternal } from '../../../../packages/github-app/src/review-readiness.ts';
import { createAdmissionCaptureClientInternal } from '../../../../packages/github-app/src/admission-capture.ts';
import {
  createSnapshotAdmissionServiceInternal,
  readSnapshotAdmissionConfiguration,
} from '../../src/admit-snapshot.ts';
import { safePath } from './snapshot-admission-loopback.mjs';
import { prepareReview } from '../../src/activities.ts';
import { readReferenceConfiguration } from '../../src/reference-configuration.ts';
import { openReferenceQueueRuntimeInternal } from '../../src/reference-queue-runtime.ts';
import { createMockReviewExecutor, readMockWorkerConfiguration } from '../../src/mock-execution.ts';

// Real HTTP and checked PostgreSQL boundaries; only the remote GitHub service is
// synthetic. No SQL, capture, scanner, gateway, composer or receipt is mocked.
const directory = await mkdtemp(join(tmpdir(), 'ctr-joined-snapshot-'));
let fixture;
let server;
let origin;
let protocolFailure;
let requests = 0;
let tokenPosts = 0;
const callTrail = [];
let wrongAppIdentity = false;
let operationFailure;
let cleanupFailure;
const headSha = 'a'.repeat(40);
const files = [
  { filename: 'src/safe.ts', content: 'export const answer = 42;\n' },
  { filename: 'src/safe.test.ts', content: 'export const covered = true;\n' },
]
  .map((file) => {
    const bytes = Buffer.from(file.content);
    return {
      ...file,
      sha: createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'),
    };
  })
  .sort((left, right) =>
    left.filename < right.filename ? -1 : left.filename > right.filename ? 1 : 0,
  );
const diff = files
  .map(
    (file) =>
      `diff --git a/${file.filename} b/${file.filename}\n--- /dev/null\n+++ b/${file.filename}\n@@ -0,0 +1 @@\n+${file.content}`,
  )
  .join('');
const keys = new Map();
const installationStates = new Map();
const tokens = new Map();

function tokenFor(state) {
  const value =
    `ghs_${state.seed.githubAppId}_` +
    'A'.repeat(180) +
    '.' +
    'B-'.repeat(90) +
    '.' +
    'C_'.repeat(80);
  // Distinguish actual installation scopes without inspecting credentials in the
  // client. Each synthetic token is deliberately longer than the old 512 limit.
  return `${value}_${state.seed.githubInstallationId}`;
}

function jwtApp(header) {
  assert.equal(typeof header, 'string');
  assert.ok(header.startsWith('Bearer '));
  const parts = header.slice(7).split('.');
  assert.equal(parts.length, 3);
  const [encodedHeader, payload, signature] = parts;
  assert.deepEqual(JSON.parse(Buffer.from(encodedHeader, 'base64url')), {
    alg: 'RS256',
    typ: 'JWT',
  });
  const claims = JSON.parse(Buffer.from(payload, 'base64url'));
  const key = [...keys.values()].find((candidate) => candidate.clientId === claims.iss);
  assert.ok(key);
  assert.ok(
    verify(
      'RSA-SHA256',
      Buffer.from(`${encodedHeader}.${payload}`),
      key.publicKey,
      Buffer.from(signature, 'base64url'),
    ),
  );
  const now = Math.floor(Date.now() / 1000);
  assert.ok(claims.iat >= now - 65 && claims.iat <= now - 55);
  assert.ok(claims.exp > now && claims.exp - claims.iat <= 600);
  return key.app;
}

async function body(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    assert.ok(size <= 16384);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function respond(request, response) {
  requests++;
  const url = new URL(request.url, origin);
  callTrail.push(`${request.method} ${url.pathname}${url.search} ${request.headers.accept}`);
  assert.equal(request.headers['user-agent'], 'ctr-pr-snapshot');
  assert.equal(request.headers['x-github-api-version'], '2026-03-10');
  function json(value, status = 200) {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(value));
  }
  if (url.pathname === '/app') {
    assert.equal(request.method, 'GET');
    assert.equal(url.search, '');
    assert.equal(request.headers.accept, 'application/vnd.github+json');
    const app = jwtApp(request.headers.authorization);
    json({ id: wrongAppIdentity ? 999 : keys.get(app).githubAppId });
    return;
  }
  const mint = /^\/app\/installations\/([1-9][0-9]*)\/access_tokens$/.exec(url.pathname);
  if (mint) {
    assert.equal(request.method, 'POST');
    assert.equal(request.headers.accept, 'application/vnd.github+json');
    assert.equal(request.headers['content-type'], 'application/json');
    const state = installationStates.get(Number(mint[1]));
    assert.ok(state);
    assert.equal(jwtApp(request.headers.authorization), state.seed.app);
    assert.deepEqual(JSON.parse(await body(request)), {
      repository_ids: [state.seed.githubRepositoryId],
      permissions: { contents: 'read', pull_requests: 'read' },
    });
    tokenPosts++;
    const token = tokenFor(state);
    assert.ok(token.length > 512);
    tokens.set(token, state);
    json(
      {
        token,
        expires_at: new Date(Date.now() + 3600000).toISOString(),
        permissions: { contents: 'read', pull_requests: 'read', metadata: 'read' },
        repositories: [{ id: state.seed.githubRepositoryId }],
      },
      201,
    );
    return;
  }
  assert.equal(request.method, 'GET');
  assert.equal(typeof request.headers.authorization, 'string');
  const state = tokens.get(request.headers.authorization.slice(7));
  assert.ok(state);
  assert.equal(request.headers.authorization, `Bearer ${tokenFor(state)}`);
  const activeFiles = state.files ?? files;
  const activeDiff = state.diff ?? diff;
  const root = `/repos/${state.seed.owner}/${state.seed.repo}`;
  const pullPath = url.pathname.startsWith(`${root}/pulls/`)
    ? Number(url.pathname.slice(`${root}/pulls/`.length))
    : NaN;
  if (pullPath === 7 || pullPath === 8) {
    assert.equal(request.headers.accept, 'application/vnd.github+json');
    state.pullReads++;
    if (state.cancelOnPull && state.pullReads === 2) {
      const cancel = state.cancelOnPull;
      state.cancelOnPull = undefined;
      cancel();
    }
    json({
      number: pullPath,
      title:
        pullPath === 7
          ? 'Acquired authoritative PR title'
          : 'Second distinct PR with identical head',
      user: { login: 'actual-github-author' },
      state: 'open',
      merged: false,
      draft: false,
      changed_files: activeFiles.length,
      base: { sha: state.baseSha, ref: 'main', repo: { id: state.seed.githubRepositoryId } },
      head: {
        sha: state.staleAt && state.pullReads >= state.staleAt ? 'f'.repeat(40) : headSha,
        ref: pullPath === 7 ? 'feature/captured-head' : 'feature/second-captured-head',
      },
    });
    return;
  }
  if (url.pathname === `${root}/compare/${state.baseSha}...${headSha}`) {
    assert.equal(url.search, '?per_page=1');
    if (request.headers.accept === 'application/vnd.github.diff') {
      response.writeHead(200, { 'content-type': 'text/plain' });
      response.end(activeDiff);
    } else {
      assert.equal(request.headers.accept, 'application/vnd.github+json');
      json({
        base_commit: { sha: state.baseSha },
        merge_base_commit: { sha: 'c'.repeat(40) },
        files: activeFiles.map((file) => ({
          filename: file.filename,
          status: 'added',
          sha: file.sha,
          additions: 1,
          deletions: 0,
          changes: 1,
        })),
      });
    }
    return;
  }
  const file = activeFiles.find((entry) => url.pathname === `${root}/git/blobs/${entry.sha}`);
  assert.ok(file);
  assert.equal(request.headers.accept, 'application/vnd.github+json');
  json({
    sha: file.sha,
    size: Buffer.byteLength(file.content),
    encoding: 'base64',
    content: Buffer.from(file.content).toString('base64'),
  });
}

function register(seed) {
  const state = { seed, baseSha: 'b'.repeat(40), pullReads: 0, staleAt: 0 };
  installationStates.set(seed.githubInstallationId, state);
  return state;
}

function configure(seed) {
  return readSnapshotAdmissionConfiguration({
    CTR_SNAPSHOT_TENANT_DATABASE_URL: fixture.serviceConnectionString,
    CTR_SNAPSHOT_TENANT_ID: seed.tenantId,
    CTR_SNAPSHOT_DATABASE_SCHEMA: fixture.schema,
  });
}
function mockConfiguration(seed) {
  const result = readMockWorkerConfiguration({
    CTR_REVIEW_EXECUTION_MODE: 'mock',
    CTR_MOCK_TENANT_DATABASE_URL: fixture.serviceConnectionString,
    CTR_MOCK_TENANT_ID: seed.tenantId,
    CTR_MOCK_DATABASE_SCHEMA: fixture.schema,
  });
  assert.ok(result);
  return result;
}
const input = (seed, pullNumber = 7) => ({
  app: seed.app,
  repositoryId: seed.repositoryId,
  pullNumber,
  expectedHeadSha: headSha,
});
function assertPersistedPublication(evidenceRow, expected) {
  const independentReviewId = createHash('sha256')
    .update(
      [
        expected.tenantId,
        expected.repository.toLowerCase(),
        String(expected.pullRequestNumber),
        expected.headSha,
      ].join(':'),
    )
    .digest('hex')
    .slice(0, 32);
  assert.equal(expected.reviewId, independentReviewId);
  assert.equal(evidenceRow.review_run_id, expected.runId);
  assert.equal(evidenceRow.evidence_digest, expected.evidenceDigest);
  assert.equal(evidenceRow.outcome.result.execution.status, 'completed');
  assert.equal(evidenceRow.outcome.result.findings.length, 0);
  const publication = evidenceRow.outcome.publication;
  assert.equal(publication.dryRun, true);
  assert.deepEqual(publication.writes, []);
  assert.equal(publication.runId, independentReviewId);
  assert.equal(publication.headSha, expected.headSha);
  assert.equal(publication.repository, expected.repository);
  assert.equal(publication.pullRequestNumber, expected.pullRequestNumber);
  assert.equal(publication.reviewEventPolicy, 'comment_only');
  assert.equal(publication.summary.reviewKey, `run:${independentReviewId}`);
  assert.equal(publication.summary.runId, independentReviewId);
  assert.equal(publication.summary.headSha, expected.headSha);
  assert.equal(publication.summary.reviewEvent, 'COMMENT');
  assert.equal(publication.summary.reviewEventPolicy, 'comment_only');
  assert.equal(publication.summary.checkConclusion, 'success');
  assert.equal(publication.review.event, 'COMMENT');
  assert.equal(publication.review.commit_id, expected.headSha);
  assert.equal(publication.check.name, 'CompleteTech Review');
  assert.equal(publication.check.head_sha, expected.headSha);
  assert.equal(publication.check.status, 'completed');
  assert.equal(publication.check.conclusion, 'success');
}
async function transport(input, options) {
  const url = new URL(String(input));
  assert.ok(safePath(url));
  assert.equal(options.redirect, 'manual');
  return globalThis.fetch(new URL(`${url.pathname}${url.search}`, origin), options);
}
function service(seed, database = fixture.database, developerMock = false) {
  return createSnapshotAdmissionServiceInternal(
    configure(seed),
    database,
    (binding) =>
      createAdmissionCaptureClientInternal(binding, keys.get(binding.app).environment, transport),
    developerMock,
  );
}
// Preserve the lower execution-boundary race regression for a directly admitted,
// unclassified run. The supported worker service now pins classified runs first;
// its stronger FK refusal is separately exercised by the PostgreSQL store suite.
async function admitWithoutClassification(seed) {
  return openCommitSnapshotStore(fixture.database).admit(
    { ...input(seed), tenantId: seed.tenantId },
    async (binding, signal) => {
      const capture = createAdmissionCaptureClientInternal(
        binding,
        keys.get(binding.app).environment,
        transport,
      );
      try {
        return await capture.capture({ pullNumber: 7, expectedHeadSha: headSha }, signal);
      } finally {
        capture.close();
      }
    },
  );
}
async function count(table, tenantId) {
  const result = await fixture.postgres.admin.query(
    `SELECT count(*)::int AS n FROM ${fixture.table(table)} WHERE tenant_id=$1`,
    [tenantId],
  );
  return result.rows[0].n;
}
function prepared(seed, receipt) {
  return prepareReview({
    tenantId: seed.tenantId,
    repository: receipt.repository,
    pullRequestNumber: receipt.pullNumber,
    headSha: receipt.headSha,
    persistedRunId: receipt.runId,
  });
}

try {
  for (const [app, githubAppId] of [
    ['review', 41],
    ['planner', 42],
  ]) {
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const path = join(directory, `${app}.pem`);
    await writeFile(path, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), {
      mode: 0o600,
    });
    const prefix = `CTR_${app.toUpperCase()}_APP`;
    keys.set(app, {
      app,
      githubAppId,
      clientId: `Iv1.${app}`,
      publicKey: pair.publicKey,
      environment: { [`${prefix}_CLIENT_ID`]: `Iv1.${app}`, [`${prefix}_PRIVATE_KEY_PATH`]: path },
    });
  }
  server = createServer((request, response) => {
    void respond(request, response).catch((error) => {
      protocolFailure ??= error;
      response.writeHead(500);
      response.end('Synthetic GitHub protocol failure');
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  origin = `http://127.0.0.1:${server.address().port}`;
  fixture = await startWorkflowHandoffFixture();
  // Operator provisioning for the concrete execution caller, separate from
  // the admission-only fixture grants. The pool remains a checked non-owner role.
  await fixture.postgres.admin.query(
    `GRANT SELECT, INSERT ON ${fixture.table('review_execution_evidence')} TO snapshot_admission_service`,
  );

  const seed = await fixture.seedBinding();
  const state = register(seed);
  assert.equal(await count('pull_requests', seed.tenantId), 0);
  const first = await service(seed).admitAndExecuteMock(
    input(seed),
    mockConfiguration(seed),
    fixture.database,
  );
  const repositoryPath = `/repos/${seed.owner}/${seed.repo}`;
  const jsonMedia = 'application/vnd.github+json';
  // Assert the externally meaningful acquisition order and request bounds,
  // without requiring separate metadata/capture clients to mint twice.
  assert.equal(callTrail[0], `GET /app ${jsonMedia}`);
  assert.ok(callTrail.length >= 8 && callTrail.length <= 11);
  const minted = callTrail.filter((call) => call.startsWith('POST '));
  assert.ok(minted.length >= 1 && minted.length <= 2);
  const pullCall = `GET ${repositoryPath}/pulls/7 ${jsonMedia}`;
  const firstPull = callTrail.indexOf(pullCall);
  const lastPull = callTrail.lastIndexOf(pullCall);
  const comparisonJson = `GET ${repositoryPath}/compare/${state.baseSha}...${headSha}?per_page=1 ${jsonMedia}`;
  const comparisonDiff = `GET ${repositoryPath}/compare/${state.baseSha}...${headSha}?per_page=1 application/vnd.github.diff`;
  for (const call of [comparisonJson, comparisonDiff]) {
    assert.equal(callTrail.filter((entry) => entry === call).length, 1);
    assert.ok(callTrail.indexOf(call) > firstPull);
  }
  for (const file of files) {
    const call = `GET ${repositoryPath}/git/blobs/${file.sha} ${jsonMedia}`;
    assert.equal(callTrail.filter((entry) => entry === call).length, 1);
    assert.ok(callTrail.indexOf(call) > callTrail.indexOf(comparisonJson));
    assert.ok(lastPull > callTrail.indexOf(call));
  }
  assert.equal(first.admission.replayed, false);
  assert.equal(first.execution.status, 'completed');
  assert.equal(first.execution.decision, 'non_blocking');
  assert.equal(first.execution.persistedRunId, first.admission.runId);
  assert.equal(first.execution.replayed, false);
  const classified = (
    await fixture.postgres.admin.query(
      `SELECT * FROM ${fixture.table('review_run_change_areas')} WHERE tenant_id=$1 AND review_run_id=$2`,
      [seed.tenantId, first.admission.runId],
    )
  ).rows[0];
  assert.equal(classified.head_sha, first.admission.headSha);
  assert.equal(classified.snapshot_id, first.admission.snapshotId);
  assert.equal(classified.taxonomy_version, 'ctr-areas-v1');
  assert.deepEqual(classified.classification.files, [
    { path: 'src/safe.test.ts', areas: ['source', 'tests'] },
    { path: 'src/safe.ts', areas: ['source'] },
  ]);
  assert.match(classified.classification_digest, /^[0-9a-f]{64}$/);
  const saved = (
    await fixture.postgres.admin.query(
      `SELECT s.*,p.title,p.author_login,p.base_ref,p.head_ref FROM ${fixture.table('commit_snapshots')} s JOIN ${fixture.table('pull_requests')} p ON p.id=s.pull_request_id AND p.tenant_id=s.tenant_id WHERE s.id=$1`,
      [first.admission.snapshotId],
    )
  ).rows[0];
  assert.equal(saved.title, 'Acquired authoritative PR title');
  assert.equal(saved.author_login, 'actual-github-author');
  assert.equal(saved.base_ref, 'main');
  assert.equal(saved.head_ref, 'feature/captured-head');
  assert.equal(saved.head_sha, headSha);
  assert.equal(saved.capture_content_hash, first.admission.contentHash);
  assert.equal(
    createHash('sha256').update(saved.capture_document).digest('hex'),
    saved.capture_content_hash,
  );
  assert.deepEqual(
    saved.files.map((file) => ({ filename: file.filename, content: file.content, sha: file.sha })),
    files,
  );
  for (const file of saved.files) {
    const bytes = Buffer.from(file.content);
    assert.equal(
      createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'),
      file.sha,
    );
  }
  const evidence = (
    await fixture.postgres.admin.query(
      `SELECT * FROM ${fixture.table('review_execution_evidence')} WHERE review_run_id=$1`,
      [first.admission.runId],
    )
  ).rows[0];
  assertPersistedPublication(evidence, {
    tenantId: seed.tenantId,
    runId: first.admission.runId,
    reviewId: first.execution.reviewId,
    evidenceDigest: first.execution.evidenceDigest,
    headSha,
    repository: `${seed.owner}/${seed.repo}`,
    pullRequestNumber: 7,
  });
  assert.deepEqual(
    evidence.input_document.files,
    files.map((file) => ({ path: file.filename, content: file.content })),
  );
  assert.deepEqual(evidence.input_document.sourceFiles, saved.files);
  const again = await service(seed).admitAndExecuteMock(
    input(seed),
    mockConfiguration(seed),
    fixture.database,
  );
  assert.equal(again.admission.runId, first.admission.runId);
  assert.equal(again.admission.snapshotId, first.admission.snapshotId);
  assert.equal(again.admission.contentHash, first.admission.contentHash);
  assert.equal(again.admission.replayed, true);
  assert.equal(again.execution.replayed, true);
  assert.equal(again.execution.evidenceDigest, first.execution.evidenceDigest);
  assert.equal(await count('review_runs', seed.tenantId), 1);
  assert.equal(await count('review_run_change_areas', seed.tenantId), 1);
  assert.deepEqual(
    (
      await fixture.postgres.admin.query(
        `SELECT * FROM ${fixture.table('review_run_change_areas')} WHERE review_run_id=$1`,
        [first.admission.runId],
      )
    ).rows,
    [classified],
  );
  assert.equal(await count('review_execution_evidence', seed.tenantId), 1);
  const replayedEvidenceRows = (
    await fixture.postgres.admin.query(
      `SELECT * FROM ${fixture.table('review_execution_evidence')} WHERE tenant_id=$1 AND review_run_id=$2`,
      [seed.tenantId, first.admission.runId],
    )
  ).rows;
  assert.equal(replayedEvidenceRows.length, 1);
  assertPersistedPublication(replayedEvidenceRows[0], {
    tenantId: seed.tenantId,
    runId: first.admission.runId,
    reviewId: again.execution.reviewId,
    evidenceDigest: first.execution.evidenceDigest,
    headSha,
    repository: `${seed.owner}/${seed.repo}`,
    pullRequestNumber: 7,
  });
  assert.deepEqual(replayedEvidenceRows[0].outcome, evidence.outcome);

  // Two distinct PRs in the same repository sharing the exact same head SHA:
  // a join on SHA (or repo + SHA) alone cannot distinguish their receipts.
  const sameHeadSeed = await fixture.seedBinding();
  register(sameHeadSeed);
  const firstPr = await service(sameHeadSeed).admitAndExecuteMock(
    input(sameHeadSeed, 7),
    mockConfiguration(sameHeadSeed),
    fixture.database,
  );
  const secondPr = await service(sameHeadSeed).admitAndExecuteMock(
    input(sameHeadSeed, 8),
    mockConfiguration(sameHeadSeed),
    fixture.database,
  );
  assert.notEqual(firstPr.admission.runId, secondPr.admission.runId);
  assert.notEqual(firstPr.admission.snapshotId, secondPr.admission.snapshotId);
  assert.notEqual(firstPr.execution.reviewId, secondPr.execution.reviewId);
  assert.equal(firstPr.admission.pullNumber, 7);
  assert.equal(secondPr.admission.pullNumber, 8);
  assert.equal(firstPr.admission.headSha, headSha);
  assert.equal(secondPr.admission.headSha, headSha);
  const secondPrReplay = await service(sameHeadSeed).admitAndExecuteMock(
    input(sameHeadSeed, 8),
    mockConfiguration(sameHeadSeed),
    fixture.database,
  );
  assert.equal(secondPrReplay.admission.runId, secondPr.admission.runId);
  assert.equal(secondPrReplay.admission.replayed, true);
  assert.equal(secondPrReplay.execution.replayed, true);
  assert.equal(secondPrReplay.execution.evidenceDigest, secondPr.execution.evidenceDigest);
  const firstPrReplay = await service(sameHeadSeed).admitAndExecuteMock(
    input(sameHeadSeed, 7),
    mockConfiguration(sameHeadSeed),
    fixture.database,
  );
  assert.equal(firstPrReplay.admission.runId, firstPr.admission.runId);
  assert.equal(firstPrReplay.admission.replayed, true);
  assert.equal(firstPrReplay.execution.replayed, true);
  assert.equal(firstPrReplay.execution.evidenceDigest, firstPr.execution.evidenceDigest);
  assert.equal(await count('pull_requests', sameHeadSeed.tenantId), 2);
  assert.equal(await count('commit_snapshots', sameHeadSeed.tenantId), 2);
  assert.equal(await count('review_runs', sameHeadSeed.tenantId), 2);
  assert.equal(await count('review_execution_evidence', sameHeadSeed.tenantId), 2);
  for (const [admitted, pullNumber] of [
    [firstPr, 7],
    [secondPr, 8],
  ]) {
    const receiptRows = (
      await fixture.postgres.admin.query(
        `SELECT * FROM ${fixture.table('review_execution_evidence')} WHERE tenant_id=$1 AND review_run_id=$2`,
        [sameHeadSeed.tenantId, admitted.admission.runId],
      )
    ).rows;
    assert.equal(receiptRows.length, 1);
    assertPersistedPublication(receiptRows[0], {
      tenantId: sameHeadSeed.tenantId,
      runId: admitted.admission.runId,
      reviewId: admitted.execution.reviewId,
      evidenceDigest: admitted.execution.evidenceDigest,
      headSha,
      repository: `${sameHeadSeed.owner}/${sameHeadSeed.repo}`,
      pullRequestNumber: pullNumber,
    });
  }
  const remoteWrites = callTrail.filter(
    (entry) =>
      !entry.startsWith('GET ') &&
      !/^POST \/app\/installations\/[1-9][0-9]*\/access_tokens /.test(entry),
  );
  assert.deepEqual(remoteWrites, []);

  // Join the real admitted reader, encrypted shared context repository and
  // mock executor with a controlled local KeyService. This key double models
  // availability and binding, not a KMS deployment or key-management proof.
  for (const table of ['context_snapshots', 'shared_context_artifacts']) {
    await fixture.postgres.admin.query(
      `GRANT SELECT, INSERT ON ${fixture.table(table)} TO snapshot_admission_service`,
    );
  }
  const contextSeed = await fixture.seedBinding();
  register(contextSeed);
  const contextAdmission = await service(contextSeed).admit(input(contextSeed));
  const contextPrepared = await prepared(contextSeed, contextAdmission);
  const reader = await openReplayAdmittedCaptureReader({
    connectionString: fixture.serviceConnectionString,
    schema: fixture.schema,
  });
  const backingKey = randomBytes(32);
  let generated = 0;
  let unwrapped = 0;
  let unavailable = false;
  let generatedBinding;
  const syntheticKeys = {
    async generate(context) {
      assert.equal(unavailable, false);
      generated++;
      generatedBinding = { ...context };
      return {
        plaintext: Buffer.from(backingKey),
        wrapped: Buffer.from('synthetic-wrapped-key'),
        keyId: 'synthetic-key',
      };
    },
    async unwrap(wrapped, keyId, context) {
      if (unavailable) throw new Error('synthetic key unavailable');
      assert.equal(Buffer.from(wrapped).toString(), 'synthetic-wrapped-key');
      assert.equal(keyId, 'synthetic-key');
      assert.deepEqual(context, generatedBinding);
      unwrapped++;
      return Buffer.from(backingKey);
    },
  };
  try {
    const shared = createLocalSharedContext(
      fixture.database,
      reader,
      syntheticKeys,
      '2099-01-01T00:00:00.000Z',
    );
    const executor = createMockReviewExecutor(
      mockConfiguration(contextSeed),
      fixture.database,
      shared,
    );
    const result = await executor.execute(contextPrepared);
    assert.equal(result.status, 'completed');
    assert.equal(result.replayed, false);
    assert.equal(generated, 1);
    assert.equal(unwrapped, 0);
    assert.equal(generatedBinding.tenantId, contextSeed.tenantId);
    assert.equal(generatedBinding.reviewRunId, contextAdmission.runId);
    assert.equal(generatedBinding.headSha, headSha);
    const stored = await fixture.postgres.admin.query(
      `SELECT * FROM ${fixture.table('shared_context_artifacts')} WHERE tenant_id=$1 AND review_run_id=$2`,
      [contextSeed.tenantId, contextAdmission.runId],
    );
    assert.equal(stored.rowCount, 1);
    assert.equal(
      Buffer.from(stored.rows[0].ciphertext).includes(Buffer.from(files[0].content)),
      false,
    );
    const replay = await executor.execute(contextPrepared);
    assert.equal(replay.replayed, true);
    assert.equal(replay.evidenceDigest, result.evidenceDigest);
    assert.equal(generated, 1, 'replay must reuse the first artifact');
    assert.equal(unwrapped, 1);
    const artifact = await shared.load(contextSeed.tenantId, contextAdmission.runId, headSha);
    const context = JSON.parse(artifact.encodedContext.slice('ctr-shared-pr-context-v1\n'.length));
    assert.equal(context.binding.snapshotId, contextAdmission.snapshotId);
    assert.equal(context.captureContentHash, contextAdmission.contentHash);
    assert.equal(context.diff, diff);
    assert.deepEqual(
      context.headFiles.map(({ filename, content }) => ({ filename, content })),
      files.map(({ filename, content }) => ({ filename, content })),
    );
    assert.equal(context.auxiliary.symbols.status, 'partial');
    assert.ok(context.auxiliary.symbols.items.some((item) => item.label === 'answer'));
    assert.equal(context.auxiliary.requirements.status, 'unknown');
    assert.equal(context.auxiliary.evidence.status, 'unknown');
    await assert.rejects(shared.load(seed.tenantId, contextAdmission.runId, headSha));
    await assert.rejects(shared.load(contextSeed.tenantId, contextAdmission.runId, 'b'.repeat(40)));
    unavailable = true;
    await assert.rejects(executor.execute(contextPrepared));
    unavailable = false;
    await fixture.postgres.admin.query(
      `UPDATE ${fixture.table('installations')} SET suspended_at=now() WHERE id=$1`,
      [contextSeed.installationId],
    );
    await assert.rejects(executor.execute(contextPrepared));
    assert.equal(generated, 1);
    assert.equal(await count('shared_context_artifacts', contextSeed.tenantId), 1);
    assert.equal(await count('review_execution_evidence', contextSeed.tenantId), 1);
  } finally {
    backingKey.fill(0);
    await reader.close();
  }

  // Admission takes the PR row before inspecting an existing run. Execution
  // must wait on their common advisory mutex before taking run/PR row locks.
  let pauseAdmission;
  let releaseAdmission;
  const admissionPaused = new Promise((resolve) => {
    pauseAdmission = resolve;
  });
  const admissionRelease = new Promise((resolve) => {
    releaseAdmission = resolve;
  });
  const pausedDatabase = {
    transaction(tenantId, operation, signal) {
      return fixture.database.transaction(
        tenantId,
        (queries) =>
          operation({
            async query(sql, parameters) {
              const result = await queries.query(sql, parameters);
              if (/\bINSERT\s+INTO\s+pull_requests\b/i.test(sql)) {
                pauseAdmission();
                await admissionRelease;
              }
              return result;
            },
          }),
        signal,
      );
    },
    async close() {
      /* This decorator borrows, and does not own, the real pool. */
    },
  };
  const waitingName = `joined-execution-${randomUUID()}`;
  let rowLockAttempted = false;
  let executionSettled = false;
  const observedDatabase = {
    transaction(tenantId, operation, signal) {
      return fixture.database.transaction(
        tenantId,
        async (queries) => {
          await queries.query("SELECT set_config('application_name',$1,true)", [waitingName]);
          return operation({
            query(sql, parameters) {
              if (/\bFOR\s+UPDATE\s+OF\s+r\b/i.test(sql)) rowLockAttempted = true;
              return queries.query(sql, parameters);
            },
          });
        },
        signal,
      );
    },
    async close() {
      /* This decorator borrows, and does not own, the real pool. */
    },
  };
  const admissionRetry = service(seed, pausedDatabase)
    .admit(input(seed))
    .then(
      (value) => ({ value }),
      (error) => ({ error }),
    );
  const paused = await Promise.race([
    admissionPaused.then(() => ({ paused: true })),
    admissionRetry.then((outcome) => ({ paused: false, outcome })),
  ]);
  assert.equal(paused.paused, true, 'Admission failed before its owned SQL barrier');
  const waitingExecution = createMockReviewExecutor(mockConfiguration(seed), observedDatabase)
    .execute(await prepared(seed, first.admission))
    .then(
      (value) => {
        executionSettled = true;
        return { value };
      },
      (error) => {
        executionSettled = true;
        return { error };
      },
    );
  let observationError;
  try {
    const deadline = Date.now() + 3000;
    let waiting;
    while (Date.now() < deadline && !executionSettled) {
      const activity = await fixture.postgres.admin.query(
        `SELECT pid,wait_event_type,wait_event FROM pg_catalog.pg_stat_activity
         WHERE datname=current_database() AND application_name=$1`,
        [waitingName],
      );
      const row = activity.rows[0];
      if (row?.wait_event_type === 'Lock') {
        waiting = row;
        break;
      }
      await delay(10);
    }
    assert.ok(waiting, 'Owned execution did not reach its lock wait');
    assert.equal(waiting.wait_event, 'advisory');
    assert.equal(rowLockAttempted, false);
    const locks = await fixture.postgres.admin.query(
      `SELECT count(*)::int AS n FROM pg_catalog.pg_locks
       WHERE pid=$1 AND relation=$2::regclass AND mode='RowShareLock'`,
      [waiting.pid, fixture.table('review_runs')],
    );
    assert.equal(locks.rows[0].n, 0);
  } catch (error) {
    observationError = error;
  } finally {
    releaseAdmission();
  }
  const [retriedAdmission, executedReplay] = await Promise.all([admissionRetry, waitingExecution]);
  if (observationError) throw observationError;
  assert.equal(retriedAdmission.error, undefined);
  assert.equal(executedReplay.error, undefined);
  assert.equal(retriedAdmission.value.runId, first.admission.runId);
  assert.equal(retriedAdmission.value.replayed, true);
  assert.equal(executedReplay.value.replayed, true);
  assert.equal(executedReplay.value.evidenceDigest, first.execution.evidenceDigest);

  // Lifecycle and execution share installation -> repository -> binding lock order.
  // Pause actual execution after the installation lock, then prove the actual
  // lifecycle capability blocks on that installation before it can update the repo.
  const concurrentSeed = await fixture.seedBinding();
  register(concurrentSeed);
  const concurrentAdmission = await service(concurrentSeed).admit(input(concurrentSeed));
  const controlRole = 'snapshot_lifecycle_control';
  const controlPassword = randomUUID();
  await fixture.postgres.admin.query(
    `CREATE ROLE ${controlRole} LOGIN PASSWORD '${controlPassword}'`,
  );
  await fixture.postgres.admin.query(`GRANT USAGE ON SCHEMA "${fixture.schema}" TO ${controlRole}`);
  await fixture.postgres.admin.query(
    `GRANT EXECUTE ON FUNCTION ${fixture.table('installation_lifecycle_read')}(text),${fixture.table('installation_lifecycle_apply')}(text,uuid,bigint,jsonb,jsonb) TO ${controlRole}`,
  );
  await fixture.postgres.worker.query(
    `INSERT INTO ${fixture.table('installation_control_grants')}(role_oid,role_name,routing_tenant,organization_id,installation_id,app_namespace,github_app_id)
     SELECT oid,rolname,$1,$2,$3,$4,$5 FROM pg_roles WHERE rolname=$6`,
    [
      concurrentSeed.tenantId,
      concurrentSeed.organizationId,
      concurrentSeed.installationId,
      concurrentSeed.app,
      concurrentSeed.githubAppId,
      controlRole,
    ],
  );
  const controlUrl = new URL(fixture.serviceConnectionString);
  controlUrl.username = controlRole;
  controlUrl.password = controlPassword;
  controlUrl.searchParams.set('application_name', 'snapshot-lifecycle-race');
  const control = openInstallationControlDatabase({
    connectionString: controlUrl.toString(),
    schema: fixture.schema,
  });
  try {
    for (const phase of ['execution', 'replay', 'admission']) {
      const lifecycleBinding = await control.read();
      let reached;
      let release;
      const locked = new Promise((resolve) => {
        reached = resolve;
      });
      const resume = new Promise((resolve) => {
        release = resolve;
      });
      const barrierDatabase = {
        transaction(tenantId, operation, signal) {
          return fixture.database.transaction(
            tenantId,
            (queries) =>
              operation({
                async query(sql, parameters) {
                  const result = await queries.query(sql, parameters);
                  if (sql.startsWith('SELECT id FROM installations') && sql.includes('FOR SHARE')) {
                    reached();
                    await resume;
                  }
                  return result;
                },
              }),
            signal,
          );
        },
        async close() {},
      };
      const operation =
        phase === 'admission'
          ? service(concurrentSeed, barrierDatabase).admit(input(concurrentSeed))
          : createMockReviewExecutor(mockConfiguration(concurrentSeed), barrierDatabase).execute(
              await prepared(concurrentSeed, concurrentAdmission),
            );
      const early = operation.then(
        () => 'settled',
        () => 'settled',
      );
      const barrier = await Promise.race([
        locked.then(() => 'locked'),
        early,
        delay(5000).then(() => 'timeout'),
      ]);
      if (barrier !== 'locked') {
        release();
        await operation.catch(() => {});
        throw new Error(
          `${phase} did not acquire installation lock before continuing (${barrier})`,
        );
      }
      let lifecycleSettled = false;
      const lifecycle = control
        .apply({
          deliveryId: randomUUID(),
          expectedRevision: lifecycleBinding.revision,
          expectedBinding: lifecycleBinding,
          observation: {
            state: 'active',
            installationId: String(concurrentSeed.githubInstallationId),
            appId: String(concurrentSeed.githubAppId),
            accountId: lifecycleBinding.organizationGithubId,
            suspendedAt: null,
            repositories: [
              {
                id: String(concurrentSeed.githubRepositoryId),
                ownerId: lifecycleBinding.organizationGithubId,
                fullName: `${concurrentSeed.owner}/${concurrentSeed.repo}`,
                defaultBranch: 'main',
                archived: false,
              },
            ],
          },
        })
        .finally(() => {
          lifecycleSettled = true;
        });
      try {
        const deadline = Date.now() + 5000;
        let waiting = false;
        while (Date.now() < deadline && !lifecycleSettled) {
          const activity = await fixture.postgres.admin.query(
            `SELECT wait_event_type FROM pg_catalog.pg_stat_activity WHERE application_name=$1`,
            ['snapshot-lifecycle-race'],
          );
          if (activity.rows.some((row) => row.wait_event_type === 'Lock')) {
            waiting = true;
            break;
          }
          await delay(10);
        }
        assert.ok(waiting, 'Lifecycle must wait on the admission or execution installation lock');
      } finally {
        release();
      }
      const [result, applied] = await Promise.all([operation, lifecycle]);
      assert.equal(result.replayed, phase !== 'execution');
      assert.equal(applied.status, 'applied');
    }
    // A lifecycle change after the unlocked hint must be observed by the
    // locked recheck; the hint cannot authorize capture or receipt replay.
    const beforeSuspension = await control.read();
    let hintReached;
    let resumeHint;
    const hinted = new Promise((resolve) => {
      hintReached = resolve;
    });
    const hintRelease = new Promise((resolve) => {
      resumeHint = resolve;
    });
    const staleDatabase = {
      transaction(tenantId, operation, signal) {
        return fixture.database.transaction(
          tenantId,
          (queries) =>
            operation({
              async query(sql, parameters) {
                const result = await queries.query(sql, parameters);
                if (sql.includes('FROM repositories r JOIN') && !sql.includes('FOR SHARE')) {
                  hintReached();
                  await hintRelease;
                }
                return result;
              },
            }),
          signal,
        );
      },
      async close() {},
    };
    const staleAdmission = service(concurrentSeed, staleDatabase)
      .admit(input(concurrentSeed))
      .then(
        (value) => ({ value }),
        (error) => ({ error }),
      );
    try {
      await hinted;
      const suspended = await control.apply({
        deliveryId: randomUUID(),
        expectedRevision: beforeSuspension.revision,
        expectedBinding: beforeSuspension,
        observation: {
          state: 'suspended',
          installationId: String(concurrentSeed.githubInstallationId),
          appId: String(concurrentSeed.githubAppId),
          accountId: beforeSuspension.organizationGithubId,
          suspendedAt: '2026-01-01T00:00:00Z',
          repositories: [],
        },
      });
      assert.equal(suspended.status, 'applied');
    } finally {
      resumeHint();
    }
    const staleResult = await staleAdmission;
    assert.ok(staleResult.error);
    assert.equal(staleResult.value, undefined);
    assert.equal(await count('review_runs', concurrentSeed.tenantId), 1);
  } finally {
    await control.close();
  }

  {
    // Rebinding committed between the unlocked admission hint and its locks must
    // never authorize a capture under either the old or new installation.
    const reboundSeed = await fixture.seedBinding();
    register(reboundSeed);
    const replacementInstallation = randomUUID();
    await fixture.postgres.admin.query(
      `INSERT INTO ${fixture.table('installations')}(id,tenant_id,organization_id,github_installation_id,app_slug,app_namespace,github_app_id)
     VALUES($1,$2,$3,$4,'replacement','review',$5)`,
      [
        replacementInstallation,
        reboundSeed.tenantId,
        reboundSeed.organizationId,
        900001,
        reboundSeed.githubAppId,
      ],
    );
    let reboundHint;
    let releaseRebound;
    const reboundHinted = new Promise((resolve) => {
      reboundHint = resolve;
    });
    const reboundRelease = new Promise((resolve) => {
      releaseRebound = resolve;
    });
    const reboundDatabase = {
      transaction(tenantId, operation, signal) {
        return fixture.database.transaction(
          tenantId,
          (queries) =>
            operation({
              async query(sql, parameters) {
                const result = await queries.query(sql, parameters);
                if (sql.includes('FROM repositories r JOIN') && !sql.includes('FOR SHARE')) {
                  reboundHint();
                  await reboundRelease;
                }
                return result;
              },
            }),
          signal,
        );
      },
      async close() {},
    };
    const callsBeforeRebind = requests;
    const reboundAdmission = service(reboundSeed, reboundDatabase)
      .admit(input(reboundSeed))
      .then(
        (value) => ({ value }),
        (error) => ({ error }),
      );
    try {
      await reboundHinted;
      const changed = await fixture.postgres.admin.query(
        `UPDATE ${fixture.table('repository_installation_bindings')} SET installation_id=$1
       WHERE tenant_id=$2 AND repository_id=$3 AND app_namespace=$4`,
        [replacementInstallation, reboundSeed.tenantId, reboundSeed.repositoryId, reboundSeed.app],
      );
      assert.equal(changed.rowCount, 1);
    } finally {
      releaseRebound();
    }
    const reboundResult = await reboundAdmission;
    assert.equal(reboundResult.value, undefined);
    assert.equal(reboundResult.error?.reason, 'admission_failed');
    assert.equal(requests, callsBeforeRebind);
    for (const table of [
      'pull_requests',
      'commit_snapshots',
      'review_runs',
      'review_execution_evidence',
    ])
      assert.equal(await count(table, reboundSeed.tenantId), 0);

    // The execution hint is not authority either: retain the older independent
    // execution guard for an unclassified direct-store admission. Classified
    // worker admissions now refuse this source change earlier via their FK.
    const sourceSeed = await fixture.seedBinding();
    const targetSeed = await fixture.seedBinding({ tenantId: sourceSeed.tenantId });
    register(sourceSeed);
    register(targetSeed);
    const sourceAdmission = await admitWithoutClassification(sourceSeed);
    assert.equal(
      (
        await fixture.postgres.admin.query(
          `SELECT count(*)::int AS n FROM ${fixture.table('review_run_change_areas')} WHERE review_run_id=$1`,
          [sourceAdmission.runId],
        )
      ).rows[0].n,
      0,
    );
    const targetAdmission = await service(targetSeed).admit(input(targetSeed));
    const targetRun = (
      await fixture.postgres.admin.query(
        `SELECT pull_request_id FROM ${fixture.table('review_runs')} WHERE id=$1`,
        [targetAdmission.runId],
      )
    ).rows[0];
    let coordinateHint;
    let releaseCoordinate;
    const coordinateHinted = new Promise((resolve) => {
      coordinateHint = resolve;
    });
    const coordinateRelease = new Promise((resolve) => {
      releaseCoordinate = resolve;
    });
    let coordinateGuard;
    let selectedRetargeted = false;
    const coordinateDatabase = {
      transaction(tenantId, operation, signal) {
        return fixture.database.transaction(
          tenantId,
          async (queries) => {
            try {
              return await operation({
                async query(sql, parameters) {
                  const result = await queries.query(sql, parameters);
                  if (sql.includes('SELECT r.repository_id,p.github_pr_number AS pull_number')) {
                    coordinateHint();
                    await coordinateRelease;
                  }
                  if (sql.includes('FROM review_runs r JOIN commit_snapshots')) {
                    assert.equal(result.rows[0]?.repository_id, targetSeed.repositoryId);
                    selectedRetargeted = true;
                  }
                  return result;
                },
              });
            } catch (error) {
              coordinateGuard = error.reason;
              throw error;
            }
          },
          signal,
        );
      },
      async close() {},
    };
    const coordinateExecution = createMockReviewExecutor(
      mockConfiguration(sourceSeed),
      coordinateDatabase,
    )
      .execute(await prepared(sourceSeed, sourceAdmission))
      .then(
        (value) => ({ value }),
        (error) => ({ error }),
      );
    try {
      await coordinateHinted;
      const client = await fixture.postgres.admin.connect();
      try {
        await client.query('BEGIN');
        await client.query(`UPDATE ${fixture.table('repositories')} SET full_name=$1 WHERE id=$2`, [
          `retired-${sourceSeed.repositoryId}/repo`,
          sourceSeed.repositoryId,
        ]);
        await client.query(`UPDATE ${fixture.table('repositories')} SET full_name=$1 WHERE id=$2`, [
          `${sourceSeed.owner}/${sourceSeed.repo}`,
          targetSeed.repositoryId,
        ]);
        const moved = await client.query(
          `UPDATE ${fixture.table('review_runs')} SET repository_id=$1,pull_request_id=$2,commit_snapshot_id=$3
         WHERE id=$4`,
          [
            targetSeed.repositoryId,
            targetRun.pull_request_id,
            targetAdmission.snapshotId,
            sourceAdmission.runId,
          ],
        );
        assert.equal(moved.rowCount, 1);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    } finally {
      releaseCoordinate();
    }
    const coordinateResult = await coordinateExecution;
    assert.equal(coordinateResult.value, undefined);
    assert.equal(coordinateResult.error?.name, 'TenantDatabaseError');
    assert.equal(coordinateResult.error?.reason, 'unavailable');
    assert.equal(selectedRetargeted, true);
    assert.equal(coordinateGuard, 'conflict');
    const afterCoordinate = await fixture.postgres.admin.query(
      `SELECT status,decision,started_at,completed_at FROM ${fixture.table('review_runs')} WHERE id=$1`,
      [sourceAdmission.runId],
    );
    assert.deepEqual(afterCoordinate.rows, [
      { status: 'admitted', decision: null, started_at: null, completed_at: null },
    ]);
    assert.equal(await count('review_execution_evidence', sourceSeed.tenantId), 0);
  }

  // Exercise the actual production CLI/public capture wrapper using a preload
  // transport forwarder loaded as static source; the origin is runtime data.
  const preload = fileURLToPath(new URL('./snapshot-admission-preload.mjs', import.meta.url));
  const cli = await promisify(execFile)(
    process.execPath,
    [
      '--import',
      'tsx',
      '--import',
      preload,
      fileURLToPath(new URL('../../src/admit-snapshot.ts', import.meta.url)),
      seed.app,
      seed.repositoryId,
      '7',
      headSha,
      'execute-mock',
    ],
    {
      env: {
        ...process.env,
        ...keys.get(seed.app).environment,
        CTR_SNAPSHOT_TEST_LOOPBACK_ORIGIN: origin,
        CTR_SNAPSHOT_TENANT_DATABASE_URL: fixture.serviceConnectionString,
        CTR_SNAPSHOT_TENANT_ID: seed.tenantId,
        CTR_SNAPSHOT_DATABASE_SCHEMA: fixture.schema,
        CTR_REVIEW_EXECUTION_MODE: 'mock',
        CTR_MOCK_TENANT_DATABASE_URL: fixture.serviceConnectionString,
        CTR_MOCK_TENANT_ID: seed.tenantId,
        CTR_MOCK_DATABASE_SCHEMA: fixture.schema,
      },
      timeout: 30000,
      maxBuffer: 64000,
    },
  );
  assert.equal(cli.stderr, '');
  for (const file of files) assert.ok(!cli.stdout.includes(file.content.trim()));
  assert.ok(!cli.stdout.includes(fixture.serviceConnectionString));
  assert.ok(!cli.stdout.includes('Bearer '));
  for (const credential of tokens.keys())
    assert.ok(!(cli.stdout + cli.stderr).includes(credential));
  const cliResult = JSON.parse(cli.stdout);
  assert.deepEqual(Object.keys(cliResult).sort(), ['admission', 'execution']);
  assert.deepEqual(Object.keys(cliResult.admission).sort(), [
    'contentHash',
    'headSha',
    'pullNumber',
    'replayed',
    'repository',
    'runId',
    'snapshotId',
    'tenantId',
  ]);
  assert.deepEqual(Object.keys(cliResult.execution).sort(), [
    'decision',
    'evidenceDigest',
    'headSha',
    'persistedRunId',
    'replayed',
    'reviewId',
    'status',
  ]);
  assert.equal(cliResult.admission.runId, first.admission.runId);
  assert.equal(cliResult.admission.replayed, true);
  assert.equal(cliResult.execution.status, 'completed');
  assert.equal(cliResult.execution.replayed, true);

  state.baseSha = 'd'.repeat(40);
  await assert.rejects(service(seed).admit(input(seed)), { reason: 'admission_failed' });
  assert.equal(await count('commit_snapshots', seed.tenantId), 1);
  state.baseSha = 'b'.repeat(40);
  const otherTenant = await fixture.seedBinding();
  register(otherTenant);
  const beforeWrongTenant = requests;
  await assert.rejects(service(otherTenant).admit(input(seed)), { reason: 'admission_failed' });
  assert.equal(requests, beforeWrongTenant);
  assert.equal(await count('pull_requests', otherTenant.tenantId), 0);
  const beforeCrossApp = requests;
  await assert.rejects(service(seed).admit({ ...input(seed), app: 'planner' }), {
    reason: 'admission_failed',
  });
  assert.equal(requests, beforeCrossApp);

  // Give the same tenant/repository a real second App mapping. Its distinct
  // capture provenance conflicts at the first-capture head identity.
  const organizationId = (
    await fixture.postgres.admin.query(
      `SELECT organization_id FROM ${fixture.table('repositories')} WHERE id=$1`,
      [seed.repositoryId],
    )
  ).rows[0].organization_id;
  const planner = {
    ...seed,
    app: 'planner',
    githubAppId: 42,
    installationId: randomUUID(),
    githubInstallationId: 9991,
  };
  await fixture.postgres.admin.query(
    `INSERT INTO ${fixture.table('installations')}(id,tenant_id,organization_id,github_installation_id,app_slug,app_namespace,github_app_id) VALUES($1,$2,$3,$4,'joined-planner','planner',42)`,
    [planner.installationId, seed.tenantId, organizationId, planner.githubInstallationId],
  );
  await fixture.postgres.admin.query(
    `INSERT INTO ${fixture.table('repository_installation_bindings')}(tenant_id,repository_id,installation_id,organization_id,app_namespace,github_app_id) VALUES($1,$2,$3,$4,'planner',42)`,
    [seed.tenantId, seed.repositoryId, planner.installationId, organizationId],
  );
  register(planner);
  await assert.rejects(service(planner).admit(input(planner)), { reason: 'admission_failed' });
  assert.equal(await count('commit_snapshots', seed.tenantId), 1);

  const stale = await fixture.seedBinding();
  register(stale).staleAt = 4;
  await assert.rejects(service(stale).admit(input(stale)), { reason: 'admission_failed' });
  assert.equal(await count('pull_requests', stale.tenantId), 0);
  assert.equal(await count('review_runs', stale.tenantId), 0);
  assert.equal(await count('review_execution_evidence', stale.tenantId), 0);
  const cancelled = await fixture.seedBinding();
  const controller = new globalThis.AbortController();
  register(cancelled).cancelOnPull = () => controller.abort();
  await assert.rejects(service(cancelled).admit(input(cancelled), controller.signal), {
    reason: 'cancelled',
  });
  assert.equal(await count('pull_requests', cancelled.tenantId), 0);
  assert.equal(await count('review_runs', cancelled.tenantId), 0);
  assert.equal(await count('review_execution_evidence', cancelled.tenantId), 0);
  const wrongApp = await fixture.seedBinding();
  register(wrongApp);
  wrongAppIdentity = true;
  const beforeWrongApp = tokenPosts;
  await assert.rejects(service(wrongApp).admit(input(wrongApp)), { reason: 'admission_failed' });
  wrongAppIdentity = false;
  assert.equal(tokenPosts, beforeWrongApp);
  assert.equal(await count('pull_requests', wrongApp.tenantId), 0);

  // Recheck current authority after admission, not just while acquiring. This
  // must fail until the execution store's captured-row binding check is wired.
  const queued = await fixture.seedBinding();
  register(queued);
  const admitted = await service(queued).admit(input(queued));
  await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('installations')} SET suspended_at=now() WHERE id=$1`,
    [queued.installationId],
  );
  await assert.rejects(
    createMockReviewExecutor(mockConfiguration(queued), fixture.database).execute(
      await prepared(queued, admitted),
    ),
  );
  assert.equal(await count('review_execution_evidence', queued.tenantId), 0);
  assert.equal(
    (
      await fixture.postgres.admin.query(
        `SELECT status FROM ${fixture.table('review_runs')} WHERE id=$1`,
        [admitted.runId],
      )
    ).rows[0].status,
    'admitted',
  );
  await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('installations')} SET suspended_at=NULL WHERE id=$1`,
    [queued.installationId],
  );
  await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('repositories')} SET archived=true WHERE id=$1`,
    [queued.repositoryId],
  );
  await assert.rejects(
    createMockReviewExecutor(mockConfiguration(queued), fixture.database).execute(
      await prepared(queued, admitted),
    ),
  );
  assert.equal(await count('review_execution_evidence', queued.tenantId), 0);
  await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('repositories')} SET archived=false WHERE id=$1`,
    [queued.repositoryId],
  );
  const queuedOrganization = (
    await fixture.postgres.admin.query(
      `SELECT organization_id FROM ${fixture.table('repositories')} WHERE id=$1`,
      [queued.repositoryId],
    )
  ).rows[0].organization_id;
  const replacementInstallation = randomUUID();
  await fixture.postgres.admin.query(
    `INSERT INTO ${fixture.table('installations')}(id,tenant_id,organization_id,github_installation_id,app_slug,app_namespace,github_app_id) VALUES($1,$2,$3,19991,'replacement-review','review',41)`,
    [replacementInstallation, queued.tenantId, queuedOrganization],
  );
  await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('repository_installation_bindings')} SET installation_id=$1 WHERE tenant_id=$2 AND repository_id=$3 AND app_namespace='review'`,
    [replacementInstallation, queued.tenantId, queued.repositoryId],
  );
  await assert.rejects(
    createMockReviewExecutor(mockConfiguration(queued), fixture.database).execute(
      await prepared(queued, admitted),
    ),
  );
  assert.equal(await count('review_execution_evidence', queued.tenantId), 0);
  await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('repository_installation_bindings')} SET installation_id=$1 WHERE tenant_id=$2 AND repository_id=$3 AND app_namespace='review'`,
    [queued.installationId, queued.tenantId, queued.repositoryId],
  );
  const resumed = await createMockReviewExecutor(
    mockConfiguration(queued),
    fixture.database,
  ).execute(await prepared(queued, admitted));
  assert.equal(resumed.status, 'completed');
  assert.equal(resumed.replayed, false);
  assert.equal(await count('review_execution_evidence', queued.tenantId), 1);
  await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('installations')} SET suspended_at=now() WHERE id=$1`,
    [seed.installationId],
  );
  await assert.rejects(
    createMockReviewExecutor(mockConfiguration(seed), fixture.database).execute(
      await prepared(seed, first.admission),
    ),
  );
  assert.equal(await count('review_execution_evidence', seed.tenantId), 1);
  assert.equal(
    (
      await fixture.postgres.admin.query(
        `SELECT evidence_digest FROM ${fixture.table('review_execution_evidence')} WHERE review_run_id=$1`,
        [first.admission.runId],
      )
    ).rows[0].evidence_digest,
    first.execution.evidenceDigest,
  );
  await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('installations')} SET suspended_at=NULL WHERE id=$1`,
    [seed.installationId],
  );
  const resumedReplay = await createMockReviewExecutor(
    mockConfiguration(seed),
    fixture.database,
  ).execute(await prepared(seed, first.admission));
  assert.equal(resumedReplay.status, 'completed');
  assert.equal(resumedReplay.replayed, true);
  assert.equal(resumedReplay.evidenceDigest, first.execution.evidenceDigest);
  // Acquisition accepts escaped text within its own byte profile. Admission
  // must enforce the exact worker projection before creating durable rows.
  for (const [fileCount, accepted] of [
    [6, false],
    [5, true],
  ]) {
    const sized = await fixture.seedBinding();
    const sizedState = register(sized);
    const sizedContent = '\t'.repeat(512 * 1024 - 2048) + '\ndone\n';
    const sizedBytes = Buffer.from(sizedContent);
    const blobSha = createHash('sha1')
      .update(`blob ${sizedBytes.length}\0`)
      .update(sizedBytes)
      .digest('hex');
    sizedState.files = Array.from({ length: fileCount }, (_, index) => ({
      filename: `src/size${index}.ts`,
      content: sizedContent,
      sha: blobSha,
    }));
    sizedState.diff = sizedState.files
      .map(
        (file) =>
          `diff --git a/${file.filename} b/${file.filename}\n--- /dev/null\n+++ b/${file.filename}\n@@ -0,0 +1 @@\n+done\n`,
      )
      .join('');
    const captureClient = createAdmissionCaptureClientInternal(
      {
        app: sized.app,
        installationId: sized.githubInstallationId,
        repositoryId: sized.githubRepositoryId,
        githubAppId: sized.githubAppId,
        owner: sized.owner,
        repo: sized.repo,
      },
      keys.get(sized.app).environment,
      transport,
    );
    let captured;
    try {
      captured = await captureClient.capture({ pullNumber: 7, expectedHeadSha: headSha });
    } finally {
      captureClient.close();
    }
    assert.equal(captured.snapshot.files.length, fileCount);
    assert.ok(Buffer.byteLength(JSON.stringify(captured.snapshot)) < 10 * 1024 * 1024);
    const projected = {
      tenantId: sized.tenantId,
      repository: `${sized.owner}/${sized.repo}`,
      pullRequestNumber: 7,
      headSha,
      files: captured.snapshot.files.map((file) => ({
        path: file.filename,
        content: file.content,
      })),
      sourceFiles: captured.snapshot.files,
    };
    const projectedBytes = Buffer.byteLength(JSON.stringify(projected));
    if (accepted) {
      assert.ok(projectedBytes < 10 * 1024 * 1024 && projectedBytes > 10 * 1024 * 1024 - 65536);
      const result = await service(sized).admitAndExecuteMock(
        input(sized),
        mockConfiguration(sized),
        fixture.database,
      );
      assert.equal(result.admission.replayed, false);
      assert.equal(result.execution.status, 'completed');
      assert.equal(await count('review_execution_evidence', sized.tenantId), 1);
    } else {
      assert.ok(projectedBytes > 10 * 1024 * 1024);
      await assert.rejects(service(sized).admit(input(sized)), { reason: 'admission_failed' });
      for (const table of [
        'pull_requests',
        'commit_snapshots',
        'review_runs',
        'review_execution_evidence',
      ])
        assert.equal(await count(table, sized.tenantId), 0);
    }
  }
  // Real seeded developer entitlement, checked tenant credential and an actual
  // admission through the same worker service used by the local reference runtime.
  await loadBillingFixtures(fixture.postgres.admin, { target: 'ci', schema: fixture.schema });
  const developerTenant = fixtureId('tenant:developer');
  // Keep this owned test valid regardless of wall-clock year. Product fixtures
  // remain bounded; only this disposable schema gets a relative test window.
  await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('billing_channels')}
    SET effective_from=now()-interval '2 days' WHERE tenant_id=$1`,
    [fixtureId('tenant:developer')],
  );
  await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('subscriptions')}
    SET effective_from=now()-interval '2 days',effective_to=now()+interval '2 days',
        current_period_start=now()-interval '2 days',current_period_end=now()+interval '2 days'
    WHERE tenant_id=$1`,
    [fixtureId('tenant:developer')],
  );
  await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('entitlements')}
    SET effective_from=now()-interval '2 days',effective_to=now()+interval '2 days'
    WHERE tenant_id=$1`,
    [fixtureId('tenant:developer')],
  );
  const developer = await fixture.seedBinding({ tenantId: developerTenant });
  register(developer);
  for (const table of [
    'developer_review_credentials',
    'entitlements',
    'billing_accounts',
    'billing_channels',
    'subscriptions',
    'usage_ledger_accounts',
    'usage_reservations',
  ]) {
    await fixture.postgres.admin.query(
      `GRANT SELECT ON ${fixture.table(table)} TO snapshot_admission_service`,
    );
  }
  await fixture.postgres.admin.query(
    `GRANT UPDATE(enabled) ON ${fixture.table('developer_review_credentials')} TO snapshot_admission_service`,
  );
  await fixture.postgres.admin.query(
    `GRANT UPDATE(created_at) ON ${fixture.table('entitlements')} TO snapshot_admission_service`,
  );
  for (const table of ['billing_accounts', 'billing_channels', 'subscriptions']) {
    await fixture.postgres.admin.query(
      `GRANT UPDATE(created_at) ON ${fixture.table(table)} TO snapshot_admission_service`,
    );
  }
  await fixture.postgres.admin.query(
    `GRANT UPDATE(updated_at) ON ${fixture.table('usage_ledger_accounts')} TO snapshot_admission_service`,
  );
  await fixture.postgres.admin.query(
    `GRANT INSERT ON ${fixture.table('usage_reservations')} TO snapshot_admission_service`,
  );
  const grantId = fixtureId('entitlement:developer:current:ctr_developer_mock_review');
  await fixture.postgres.admin.query(
    `INSERT INTO ${fixture.table('developer_review_credentials')}(tenant_id,role_oid,role_name,entitlement_id,valid_from,valid_to)
    SELECT $1,oid,rolname,$2,now()-interval '1 day',now()+interval '1 day' FROM pg_roles WHERE rolname='snapshot_admission_service'`,
    [developerTenant, grantId],
  );
  const referenceEnvironment = {
    CTR_QUEUE_REFERENCE_MODE: 'local-synthetic',
    CTR_QUEUE_DEVELOPER_GRANT_MODE: 'fixture-v3',
    BILLING_MODE: 'disabled',
    CTR_SNAPSHOT_TENANT_ID: developerTenant,
    CTR_SNAPSHOT_TENANT_DATABASE_URL: 'postgres://tenant:synthetic@127.0.0.1:5432/reference',
    CTR_QUEUE_METADATA_DATABASE_URL: 'postgres://routing:synthetic@127.0.0.1:5432/reference',
    CTR_QUEUE_TEMPORAL_ADDRESS: '127.0.0.1:17233',
    CTR_QUEUE_TEMPORAL_NAMESPACE: 'ctr-reference-test',
    CTR_QUEUE_SQS_ENDPOINT: 'http://127.0.0.1:14566',
    CTR_QUEUE_URL: 'http://127.0.0.1:14566/000000000000/reference',
  };
  const referenceConfiguration = readReferenceConfiguration(referenceEnvironment);
  // The actual reference-runtime composition, checked database, durable queue
  // handoff and mock executor run together. Queue, Temporal and GitHub are
  // controlled local transports, not external providers.
  const deliveryId = randomUUID();
  const payload = {
    action: 'opened',
    number: 7,
    installation: { id: developer.githubInstallationId },
    repository: { id: developer.githubRepositoryId },
    pull_request: { number: 7, state: 'open', draft: false, head: { sha: headSha } },
  };
  const rawBody = Buffer.from(JSON.stringify(payload));
  const delivery = await fixture.postgres.admin.query(
    `INSERT INTO ${fixture.table('webhook_deliveries')}
    (tenant_id,app_slug,delivery_id,event,action,payload,signature_valid,installation_id,github_app_id,raw_body,raw_sha256,retained_headers,key_generation)
    VALUES($1,'review',$2,'pull_request','opened',$3,true,$4,$5,$6,$7,$8,'current') RETURNING id`,
    [
      developerTenant,
      deliveryId,
      payload,
      developer.installationId,
      developer.githubAppId,
      rawBody,
      createHash('sha256').update(rawBody).digest('hex'),
      {
        'content-type': 'application/json',
        'x-github-delivery': deliveryId,
        'x-github-event': 'pull_request',
      },
    ],
  );
  const outbox = await fixture.postgres.admin.query(
    `INSERT INTO ${fixture.table('webhook_outbox')}
    (tenant_id,delivery_id,installation_id,app_namespace,state,queued_at)
    VALUES($1,$2,$3,'review','queued',now()) RETURNING id`,
    [developerTenant, delivery.rows[0].id, developer.installationId],
  );
  let delivered = false;
  let acknowledged = false;
  let runtimeExecution;
  const referenceRuntime = await openReferenceQueueRuntimeInternal(
    referenceEnvironment,
    undefined,
    'consume',
    {
      openDatabase: () => ({ transaction: fixture.database.transaction, close: async () => {} }),
      openRouting: () => ({ ...fixture.routing, close: async () => {} }),
      readReviewReadiness: (binding, pullNumber, signal) =>
        readReviewReadinessInternal(
          binding,
          pullNumber,
          signal,
          keys.get(binding.app).environment,
          transport,
        ),
      createAdmission: (configuration, database, developerMock) =>
        createSnapshotAdmissionServiceInternal(
          configuration,
          database,
          (binding) =>
            createAdmissionCaptureClientInternal(
              binding,
              keys.get(binding.app).environment,
              transport,
            ),
          developerMock,
        ),
      createQueue: () => ({
        queue: {
          async receive() {
            if (delivered) return { deliveries: [], rejected: [] };
            delivered = true;
            return {
              deliveries: [
                { reference: { version: 1, id: outbox.rows[0].id }, receipt: 'owned-receipt' },
              ],
              rejected: [],
            };
          },
          async delete(receipt) {
            assert.equal(receipt, 'owned-receipt');
            acknowledged = true;
          },
          async changeVisibility() {
            throw new Error('unexpected queue deferral');
          },
        },
        close() {},
      }),
      openTemporal: async () => ({
        async ensureStarted(handoff) {
          const request = await prepareReview({
            tenantId: developerTenant,
            persistedRunId: handoff.runId,
            repository: handoff.repository,
            pullRequestNumber: handoff.pullNumber,
            headSha: handoff.headSha,
          });
          runtimeExecution = await createMockReviewExecutor(
            mockConfiguration(developer),
            fixture.database,
          ).execute(request);
          return { temporalRunId: randomUUID() };
        },
        async close() {},
      }),
    },
  );
  try {
    const result = await referenceRuntime.pollOnce();
    assert.equal(result.kind, 'handed_off');
    assert.equal(acknowledged, true);
    assert.equal(runtimeExecution.status, 'completed');
    assert.equal(runtimeExecution.decision, 'non_blocking');
    assert.equal(await count('usage_reservations', developerTenant), 1);
  } finally {
    await referenceRuntime.close();
  }
  const developerService = service(
    developer,
    fixture.database,
    referenceConfiguration.developerMock,
  );
  const approved = await developerService.admitAndExecuteMock(
    input(developer),
    mockConfiguration(developer),
    fixture.database,
  );
  assert.equal(approved.execution.status, 'completed');
  assert.equal(approved.execution.decision, 'non_blocking');
  const retried = await developerService.admit(input(developer));
  assert.equal(retried.runId, approved.admission.runId);
  assert.equal(await count('usage_reservations', developerTenant), 1);
  // The standalone/default admission call cannot bypass the fixture policy.
  const withoutFlag = service(developer, fixture.database);
  await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('developer_review_credentials')} SET enabled=false WHERE tenant_id=$1`,
    [developerTenant],
  );
  await assert.rejects(withoutFlag.admit(input(developer)), { reason: 'admission_failed' });
  await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('developer_review_credentials')} SET enabled=true WHERE tenant_id=$1`,
    [developerTenant],
  );
  assert.equal((await withoutFlag.admit(input(developer))).runId, approved.admission.runId);
  // The committed receipt and reservation now retain one immutable observation.
  const mockUsage = await fixture.postgres.admin.query(
    `SELECT e.review_run_id,e.kind,e.units::text,e.cost_micros::text,e.idempotency_key,e.details
       FROM ${fixture.table('usage_events')} e WHERE e.tenant_id=$1`,
    [developerTenant],
  );
  assert.equal(mockUsage.rowCount, 1);
  assert.deepEqual(mockUsage.rows[0], {
    review_run_id: approved.admission.runId,
    kind: 'review',
    units: '1.0000',
    cost_micros: '0',
    idempotency_key: `developer-mock-usage:${approved.admission.runId}`,
    details: {
      contract: 'developer-mock-v1',
      execution_status: 'completed',
      evidence_digest: approved.execution.evidenceDigest,
    },
  });
  await assert.rejects(
    fixture.postgres.admin.query(
      `DELETE FROM ${fixture.table('usage_reservations')} WHERE tenant_id=$1 AND review_run_id=$2`,
      [developerTenant, approved.admission.runId],
    ),
  );
  await assert.rejects(
    fixture.database.transaction(developerTenant, (q) =>
      q.query('UPDATE developer_review_credentials SET enabled=false WHERE tenant_id=$1', [
        developerTenant,
      ]),
    ),
  );
  await assert.rejects(
    fixture.database.transaction(developerTenant, (q) =>
      q.query('UPDATE entitlements SET created_at=now() WHERE id=$1', [grantId]),
    ),
  );
  // A second equally provisioned non-owner login has no operator binding.
  const otherPassword = randomUUID();
  await fixture.postgres.admin.query(
    `CREATE ROLE unrelated_admission_service LOGIN PASSWORD '${otherPassword}'`,
  );
  await fixture.postgres.admin.query(
    `GRANT USAGE ON SCHEMA "${fixture.schema}" TO unrelated_admission_service`,
  );
  for (const name of ['installations', 'repositories', 'repository_installation_bindings']) {
    await fixture.postgres.admin.query(
      `GRANT SELECT, UPDATE ON ${fixture.table(name)} TO unrelated_admission_service`,
    );
  }
  for (const name of ['pull_requests', 'commit_snapshots', 'review_runs']) {
    await fixture.postgres.admin.query(
      `GRANT SELECT, INSERT, UPDATE ON ${fixture.table(name)} TO unrelated_admission_service`,
    );
  }
  await fixture.postgres.admin.query(
    `GRANT SELECT, INSERT ON ${fixture.table('review_run_change_areas')} TO unrelated_admission_service`,
  );
  for (const table of [
    'developer_review_credentials',
    'entitlements',
    'billing_accounts',
    'billing_channels',
    'subscriptions',
    'usage_ledger_accounts',
    'usage_reservations',
  ]) {
    await fixture.postgres.admin.query(
      `GRANT SELECT ON ${fixture.table(table)} TO unrelated_admission_service`,
    );
  }
  for (const [table, column] of [
    ['developer_review_credentials', 'enabled'],
    ['entitlements', 'created_at'],
    ['billing_accounts', 'created_at'],
    ['billing_channels', 'created_at'],
    ['subscriptions', 'created_at'],
    ['usage_ledger_accounts', 'updated_at'],
  ]) {
    await fixture.postgres.admin.query(
      `GRANT UPDATE(${column}) ON ${fixture.table(table)} TO unrelated_admission_service`,
    );
  }
  await fixture.postgres.admin.query(
    `GRANT INSERT ON ${fixture.table('usage_reservations')} TO unrelated_admission_service`,
  );
  const otherUrl = new URL(fixture.serviceConnectionString);
  otherUrl.username = 'unrelated_admission_service';
  otherUrl.password = otherPassword;
  const otherDatabase = openTenantDatabase({
    connectionString: otherUrl.toString(),
    schema: fixture.schema,
    transactionTimeoutMs: 60000,
  });
  try {
    const requestsBeforeDenial = requests;
    await assert.rejects(service(developer, otherDatabase, true).admit(input(developer)), {
      reason: 'admission_failed',
    });
    assert.equal(requests, requestsBeforeDenial);
  } finally {
    await otherDatabase.close();
  }
  // A login that could mint balance or release holds is not a safe admission credential.
  for (const [table, privilege] of [
    ['usage_ledger_accounts', 'UPDATE(review_unit_balance)'],
    ['usage_ledger_accounts', 'DELETE'],
    ['usage_reservations', 'UPDATE(status)'],
    ['usage_reservations', 'DELETE'],
    ['usage_settlements', 'INSERT'],
  ]) {
    await fixture.postgres.admin.query(
      `GRANT ${privilege} ON ${fixture.table(table)} TO snapshot_admission_service`,
    );
    try {
      const requestsBeforeDenial = requests;
      await assert.rejects(developerService.admit(input(developer)), {
        reason: 'admission_failed',
      });
      assert.equal(requests, requestsBeforeDenial);
    } finally {
      await fixture.postgres.admin.query(
        `REVOKE ${privilege} ON ${fixture.table(table)} FROM snapshot_admission_service`,
      );
    }
  }
  // Reservation parents include run and ledger ancestry. PostgreSQL role
  // membership is rejected by the tenant pool; PUBLIC also confers inherited
  // privileges and must be rejected by the admission capability check.
  const unrelatedDelete = await fixture.postgres.admin.query(
    `SELECT pg_catalog.has_table_privilege('snapshot_admission_service',$1::regclass,'DELETE') AS granted`,
    [fixture.table('review_workflow_handoffs')],
  );
  assert.equal(unrelatedDelete.rows[0].granted, true);
  for (const [table, privilege, recipient] of [
    ['review_runs', 'DELETE', 'snapshot_admission_service'],
    ['commit_snapshots', 'TRUNCATE', 'snapshot_admission_service'],
    ['pull_requests', 'DELETE', 'snapshot_admission_service'],
    ['repositories', 'DELETE', 'snapshot_admission_service'],
    ['installations', 'DELETE', 'snapshot_admission_service'],
    ['organizations', 'DELETE', 'snapshot_admission_service'],
    ['billing_accounts', 'DELETE', 'snapshot_admission_service'],
    ['tenants', 'DELETE', 'snapshot_admission_service'],
    ['review_runs', 'DELETE', 'PUBLIC'],
    ['repositories', 'DELETE', 'PUBLIC'],
    ['review_runs', 'TRUNCATE', 'snapshot_admission_service'],
    ['billing_accounts', 'TRUNCATE', 'snapshot_admission_service'],
    ['review_runs', 'TRUNCATE', 'PUBLIC'],
  ]) {
    const hasPrivilege = async () =>
      (
        await fixture.postgres.admin.query(
          `SELECT pg_catalog.has_table_privilege('snapshot_admission_service',$1::regclass,$2) AS granted`,
          [fixture.table(table), privilege],
        )
      ).rows[0].granted;
    assert.equal(await hasPrivilege(), false);
    await fixture.postgres.admin.query(
      `GRANT ${privilege} ON ${fixture.table(table)} TO ${recipient}`,
    );
    try {
      assert.equal(await hasPrivilege(), true);
      const requestsBeforeDenial = requests;
      await assert.rejects(
        developerService.admit(input(developer)),
        {
          reason: 'admission_failed',
        },
        `${recipient} ${privilege} ${table} must fail closed`,
      );
      assert.equal(requests, requestsBeforeDenial);
    } finally {
      await fixture.postgres.admin.query(
        `REVOKE ${privilege} ON ${fixture.table(table)} FROM ${recipient}`,
      );
    }
    assert.equal(await hasPrivilege(), false);
  }
  await fixture.postgres.admin.query(`CREATE ROLE developer_cascade_parent NOLOGIN`);
  await fixture.postgres.admin.query(
    `GRANT DELETE ON ${fixture.table('review_runs')} TO developer_cascade_parent`,
  );
  await fixture.postgres.admin.query(
    'GRANT developer_cascade_parent TO snapshot_admission_service',
  );
  try {
    const inherited = await fixture.postgres.admin.query(
      `SELECT pg_catalog.has_table_privilege('snapshot_admission_service',$1::regclass,'DELETE') AS granted`,
      [fixture.table('review_runs')],
    );
    assert.equal(inherited.rows[0].granted, true);
    const requestsBeforeDenial = requests;
    await assert.rejects(developerService.admit(input(developer)), { reason: 'admission_failed' });
    assert.equal(requests, requestsBeforeDenial);
  } finally {
    await fixture.postgres.admin.query(
      'REVOKE developer_cascade_parent FROM snapshot_admission_service',
    );
    await fixture.postgres.admin.query(
      `REVOKE DELETE ON ${fixture.table('review_runs')} FROM developer_cascade_parent`,
    );
    await fixture.postgres.admin.query('DROP ROLE developer_cascade_parent');
  }
  // DELETE on the snapshot parent is RESTRICT, so it cannot cascade to the
  // retained run/reservation and should not be mistaken for a cascade path.
  await fixture.postgres.admin.query(
    `GRANT DELETE ON ${fixture.table('commit_snapshots')} TO snapshot_admission_service`,
  );
  try {
    assert.equal((await developerService.admit(input(developer))).runId, approved.admission.runId);
  } finally {
    await fixture.postgres.admin.query(
      `REVOKE DELETE ON ${fixture.table('commit_snapshots')} FROM snapshot_admission_service`,
    );
  }
  // A future unexpectedly deep FK graph must fail closed instead of being
  // silently truncated. These tables live only in the disposable test schema.
  for (let index = 17; index >= 0; index--) {
    const parent =
      index === 17
        ? ''
        : `REFERENCES ${fixture.table(`deep_parent_${index + 1}`)}(id) ON DELETE CASCADE`;
    await fixture.postgres.admin.query(
      `CREATE TABLE ${fixture.table(`deep_parent_${index}`)} (id integer PRIMARY KEY, parent integer ${parent})`,
    );
  }
  await fixture.postgres.admin.query(
    `ALTER TABLE ${fixture.table('tenants')} ADD COLUMN owned_deep_parent integer REFERENCES ${fixture.table('deep_parent_0')}(id) ON DELETE CASCADE`,
  );
  try {
    const requestsBeforeDenial = requests;
    await assert.rejects(developerService.admit(input(developer)), { reason: 'admission_failed' });
    assert.equal(requests, requestsBeforeDenial);
  } finally {
    await fixture.postgres.admin.query(
      `ALTER TABLE ${fixture.table('tenants')} DROP COLUMN owned_deep_parent`,
    );
    for (let index = 0; index <= 17; index++)
      await fixture.postgres.admin.query(`DROP TABLE ${fixture.table(`deep_parent_${index}`)}`);
  }
  // Unrelated scoped deletes do not prevent an exact already-authorized replay.
  assert.equal((await developerService.admit(input(developer))).runId, approved.admission.runId);
  const unrelated = await fixture.seedBinding();
  register(unrelated);
  await assert.rejects(service(unrelated, fixture.database, true).admit(input(unrelated)), {
    reason: 'admission_failed',
  });
  await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('developer_review_credentials')} SET enabled=false WHERE tenant_id=$1`,
    [developerTenant],
  );
  await assert.rejects(developerService.admit(input(developer)), { reason: 'admission_failed' });
  await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('developer_review_credentials')} SET enabled=true WHERE tenant_id=$1`,
    [developerTenant],
  );
  await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('developer_review_credentials')} SET valid_from=now()-interval '2 days',valid_to=now()-interval '1 day' WHERE tenant_id=$1`,
    [developerTenant],
  );
  await assert.rejects(developerService.admit(input(developer)), { reason: 'admission_failed' });
  await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('developer_review_credentials')} SET valid_from=now()-interval '1 day',valid_to=now()+interval '1 day' WHERE tenant_id=$1`,
    [developerTenant],
  );

  await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('entitlements')} SET effective_from=now()+interval '1 day' WHERE id=$1`,
    [grantId],
  );
  await assert.rejects(developerService.admit(input(developer)), { reason: 'admission_failed' });
  await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('entitlements')} SET effective_from=now()-interval '2 days' WHERE id=$1`,
    [grantId],
  );
  await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('entitlements')} SET effective_to=now()-interval '1 day' WHERE id=$1`,
    [grantId],
  );
  await assert.rejects(developerService.admit(input(developer)), { reason: 'admission_failed' });
  await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('entitlements')} SET effective_to=now()+interval '2 days' WHERE id=$1`,
    [grantId],
  );
  const overBudget = await fixture.seedBinding({ tenantId: developerTenant });
  register(overBudget);
  await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('usage_ledger_accounts')} SET review_unit_balance=1 WHERE tenant_id=$1`,
    [developerTenant],
  );
  await assert.rejects(service(overBudget, fixture.database, true).admit(input(overBudget)), {
    reason: 'admission_failed',
  });
  assert.equal(await count('review_runs', developerTenant), 1);
  await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('usage_ledger_accounts')} SET review_unit_balance=101 WHERE tenant_id=$1`,
    [developerTenant],
  );
  // Mutable balance/safety cannot enlarge the 100-unit entitlement. Two
  // concurrent different runs contend for its last unit; a retry is free.
  await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('usage_ledger_accounts')}
    SET review_unit_balance=10000,safety_reserve_units=0 WHERE tenant_id=$1`,
    [developerTenant],
  );
  await fixture.postgres.admin.query(
    `INSERT INTO ${fixture.table('usage_reservations')}
    (tenant_id,account_id,idempotency_key,requested_units,requested_cost_micros)
    VALUES($1,$2,'owned:consume-98',98,0)`,
    [developerTenant, fixtureId('ledger:developer')],
  );
  const lastA = await fixture.seedBinding({ tenantId: developerTenant });
  const lastB = await fixture.seedBinding({ tenantId: developerTenant });
  register(lastA);
  register(lastB);
  const lastResults = await Promise.allSettled([
    service(lastA, fixture.database).admit(input(lastA)),
    service(lastB, fixture.database).admit(input(lastB)),
  ]);
  assert.equal(lastResults.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(lastResults.filter((result) => result.status === 'rejected').length, 1);
  assert.equal(await count('usage_reservations', developerTenant), 3);
  assert.equal((await withoutFlag.admit(input(developer))).runId, approved.admission.runId);
  const exceeded = await fixture.seedBinding({ tenantId: developerTenant });
  register(exceeded);
  await assert.rejects(service(exceeded, fixture.database).admit(input(exceeded)), {
    reason: 'admission_failed',
  });
  assert.equal(await count('usage_reservations', developerTenant), 3);
  await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('billing_channels')} SET channel='stripe' WHERE tenant_id=$1`,
    [developerTenant],
  );
  await assert.rejects(developerService.admit(input(developer)), { reason: 'admission_failed' });
  assert.equal(await count('usage_reservations', developerTenant), 3);
  assert.equal(protocolFailure, undefined);
} catch (error) {
  operationFailure = error;
} finally {
  const cleanup = [];
  if (server) {
    const closed = new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    server.closeIdleConnections();
    server.closeAllConnections();
    cleanup.push(closed);
  }
  if (fixture) cleanup.push(fixture.close());
  cleanup.push(rm(directory, { recursive: true, force: true }));
  const outcomes = await Promise.allSettled(cleanup);
  cleanupFailure = outcomes.some((outcome) => outcome.status === 'rejected');
}
if (operationFailure) throw operationFailure;
assert.equal(cleanupFailure, false, 'Owned snapshot integration cleanup failed');
process.stdout.write('owned snapshot admission and worker integration passed\n');
