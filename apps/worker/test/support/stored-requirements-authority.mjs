import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import process from 'node:process';
import { URL } from 'node:url';
import {
  AdmittedCaptureReaderError,
  openAdmittedCaptureReader,
} from '../../../../packages/db/src/admitted-capture-reader.ts';
import { openCommitSnapshotStore } from '../../../../packages/db/src/commit-snapshot-store.ts';
import {
  createSharedContextArtifactRepository,
  SharedContextStoreError,
} from '../../../../packages/db/src/shared-context-artifact-store.ts';
import {
  openTenantDatabase,
  TenantDatabaseError,
} from '../../../../packages/db/src/tenant-database.ts';
import { startSnapshotAdmissionFixture } from '../../../../packages/db/test/support/snapshot-admission-fixture.ts';
import { consumeSharedPrContext } from '../../../../packages/review/src/shared-pr-context-consumer.ts';

const CONTEXT_DOMAIN = 'ctr-shared-pr-context-v1\n';
const BUDGET_BYTES = 4 * 1024 * 1024;
const EXPIRES_AT = '2099-01-01T00:00:00.000Z';
const HEAD_SHA = 'a'.repeat(40);
const BASE_SHA = 'b'.repeat(40);
const MERGE_BASE_SHA = 'c'.repeat(40);
const SOURCE_ID = 'fixture-linked-requirements-v1';
const FILE_CONTENT = 'export const authorized = true;\n';

const sha256 = (value) => createHash('sha256').update(value, 'utf8').digest('hex');

const gitBlobSha1 = (content) => {
  const bytes = Buffer.from(content, 'utf8');
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
};

const CAPTURE_FILES = [
  {
    filename: 'src/authority.ts',
    status: 'added',
    sha: gitBlobSha1(FILE_CONTENT),
    additions: 1,
    deletions: 0,
    changes: 1,
    content: FILE_CONTENT,
  },
];

const CAPTURE_DIFF =
  'diff --git a/src/authority.ts b/src/authority.ts\n--- /dev/null\n+++ b/src/authority.ts\n@@ -0,0 +1 @@\n+export const authorized = true;\n';

async function admitRun(fixture, seed) {
  const content = {
    schemaVersion: 1,
    app: seed.app,
    installationId: seed.githubInstallationId,
    repositoryId: seed.githubRepositoryId,
    owner: seed.owner,
    repo: seed.repo,
    pullNumber: 7,
    headSha: HEAD_SHA,
    baseSha: BASE_SHA,
    mergeBaseSha: MERGE_BASE_SHA,
    files: CAPTURE_FILES,
    diff: CAPTURE_DIFF,
  };
  const contentHash = sha256(JSON.stringify(content));
  return openCommitSnapshotStore(fixture.database).admit(
    {
      tenantId: seed.tenantId,
      repositoryId: seed.repositoryId,
      app: seed.app,
      pullNumber: 7,
      expectedHeadSha: HEAD_SHA,
    },
    async () => ({
      snapshot: { ...content, contentHash },
      pullRequest: {
        title: 'Synthetic authority verification PR',
        authorLogin: 'fixture-author',
        baseRef: 'main',
        headRef: 'feature/stored-requirements-authority',
        state: 'open',
      },
    }),
  );
}

function buildRequirementsSection(binding, items) {
  return {
    formatVersion: 1,
    status: 'complete',
    tenantId: binding.tenantId,
    runId: binding.runId,
    snapshotId: binding.snapshotId,
    headSha: binding.headSha,
    sourceId: SOURCE_ID,
    sourceDigest: sha256(JSON.stringify(items)),
    items,
  };
}

const envelopeKey = randomBytes(32);
const envelopeCounts = { seal: 0, open: 0 };
const envelope = {
  async seal(plaintext, binding) {
    envelopeCounts.seal++;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', envelopeKey, iv);
    cipher.setAAD(Buffer.from(JSON.stringify(binding), 'utf8'));
    return Buffer.concat([iv, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  },
  async open(ciphertext, binding) {
    envelopeCounts.open++;
    const raw = Buffer.from(ciphertext);
    const decipher = createDecipheriv('aes-256-gcm', envelopeKey, raw.subarray(0, 12));
    decipher.setAAD(Buffer.from(JSON.stringify(binding), 'utf8'));
    decipher.setAuthTag(raw.subarray(-16));
    return Buffer.concat([decipher.update(raw.subarray(12, -16)), decipher.final()]);
  },
};

let fixture;
let restrictedDatabase;
let reader;
let closeError;

try {
  fixture = await startSnapshotAdmissionFixture();

  // Provision a restricted non-owner test role scoped to capture reading and
  // immutable shared context storage, without mutating fixture or production roles.
  const roleName = 'stored_requirements_authority_service';
  const rolePassword = randomUUID();
  await fixture.postgres.admin.query(`CREATE ROLE ${roleName} LOGIN PASSWORD '${rolePassword}'`);
  await fixture.postgres.admin.query(`GRANT USAGE ON SCHEMA "${fixture.schema}" TO ${roleName}`);
  for (const tableName of [
    'installations',
    'repositories',
    'repository_installation_bindings',
    'pull_requests',
    'commit_snapshots',
    'review_runs',
  ]) {
    await fixture.postgres.admin.query(
      `GRANT SELECT ON ${fixture.table(tableName)} TO ${roleName}`,
    );
  }
  for (const tableName of ['context_snapshots', 'shared_context_artifacts']) {
    await fixture.postgres.admin.query(
      `GRANT SELECT, INSERT ON ${fixture.table(tableName)} TO ${roleName}`,
    );
  }

  const restrictedUrl = new URL(fixture.serviceConnectionString);
  restrictedUrl.username = roleName;
  restrictedUrl.password = rolePassword;
  const restrictedConnectionString = restrictedUrl.toString();

  restrictedDatabase = openTenantDatabase({
    connectionString: restrictedConnectionString,
    schema: fixture.schema,
    maxConnections: 2,
    transactionTimeoutMs: 60_000,
  });
  reader = await openAdmittedCaptureReader({
    connectionString: restrictedConnectionString,
    schema: fixture.schema,
  });

  async function persistedRows(tenantId, runId) {
    const snapshots = await fixture.postgres.admin.query(
      `SELECT id::text AS id, head_sha, content_hash
       FROM ${fixture.table('context_snapshots')}
       WHERE tenant_id=$1 AND review_run_id=$2`,
      [tenantId, runId],
    );
    const artifacts = await fixture.postgres.admin.query(
      `SELECT head_sha, context_snapshot_id::text AS context_snapshot_id, content_hash, byte_length, ciphertext
       FROM ${fixture.table('shared_context_artifacts')}
       WHERE tenant_id=$1 AND review_run_id=$2`,
      [tenantId, runId],
    );
    return { snapshots: snapshots.rows, artifacts: artifacts.rows };
  }

  // 1. Pause the synthetic requirements loader after authorized capture, commit
  // suspension from the fixture admin connection, resume creation, and prove
  // the existing authorization checks prevent any usable or persisted artifact.
  const suspendedSeed = await fixture.seedBinding();
  const suspendedAdmission = await admitRun(fixture, suspendedSeed);
  const suspendedRequest = {
    tenantId: suspendedSeed.tenantId,
    runId: suspendedAdmission.runId,
    expectedHeadSha: HEAD_SHA,
    budgetBytes: BUDGET_BYTES,
  };

  let markLoaderEntered;
  let releaseLoader;
  const loaderEntered = new Promise((resolve) => {
    markLoaderEntered = resolve;
  });
  const resumeLoader = new Promise((resolve) => {
    releaseLoader = resolve;
  });

  let suspendedLoadCalls = 0;
  const suspendedItems = [
    { id: 'REQ-SUSP-1', text: 'Suspended run canary requirement must never persist.' },
  ];
  const pausedLoader = {
    async load(binding) {
      suspendedLoadCalls++;
      assert.equal(Object.isFrozen(binding), true);
      assert.deepEqual(binding, {
        tenantId: suspendedSeed.tenantId,
        runId: suspendedAdmission.runId,
        snapshotId: suspendedAdmission.snapshotId,
        headSha: HEAD_SHA,
      });
      markLoaderEntered();
      await resumeLoader;
      return buildRequirementsSection(binding, suspendedItems);
    },
  };

  const firstRepository = createSharedContextArtifactRepository(
    restrictedDatabase,
    envelope,
    EXPIRES_AT,
  );
  const pendingSuspendedCreate = consumeSharedPrContext(
    reader,
    firstRepository,
    suspendedRequest,
    undefined,
    pausedLoader,
  ).then(
    (value) => ({ ok: true, value }),
    (error) => ({ ok: false, error }),
  );

  const entered = await Promise.race([
    loaderEntered.then(() => ({ entered: true })),
    pendingSuspendedCreate.then((outcome) => ({ entered: false, outcome })),
  ]);
  assert.equal(
    entered.entered,
    true,
    `Requirements loader did not pause after authorized capture: ${JSON.stringify(entered)}`,
  );
  assert.equal(suspendedLoadCalls, 1);

  try {
    const suspended = await fixture.postgres.admin.query(
      `UPDATE ${fixture.table('installations')} SET suspended_at=now() WHERE id=$1 RETURNING suspended_at`,
      [suspendedSeed.installationId],
    );
    assert.equal(suspended.rowCount, 1);
    assert.ok(suspended.rows[0]?.suspended_at);
  } finally {
    releaseLoader();
  }

  const suspendedOutcome = await pendingSuspendedCreate;
  assert.equal(
    suspendedOutcome.ok,
    false,
    'Suspended installation must not produce a usable complete artifact',
  );
  assert.ok(suspendedOutcome.error instanceof SharedContextStoreError);
  assert.equal(suspendedOutcome.error.message, 'Shared context store unavailable');
  assert.equal(suspendedLoadCalls, 1);
  assert.equal(envelopeCounts.seal, 0);
  assert.equal(envelopeCounts.open, 0);

  const suspendedPersisted = await persistedRows(suspendedSeed.tenantId, suspendedAdmission.runId);
  assert.equal(suspendedPersisted.snapshots.length, 0);
  assert.equal(suspendedPersisted.artifacts.length, 0);

  // Subsequent reads against the suspended run must fail at capture authorization
  // without invoking the loader or touching storage.
  let postSuspendLoadCalls = 0;
  await assert.rejects(
    consumeSharedPrContext(reader, firstRepository, suspendedRequest, undefined, {
      async load() {
        postSuspendLoadCalls++;
        throw new Error('requirements loader must not run for a suspended installation');
      },
    }),
    (error) => error instanceof AdmittedCaptureReaderError && error.reason === 'not_ready',
  );
  assert.equal(postSuspendLoadCalls, 0);
  assert.equal(envelopeCounts.seal, 0);
  assert.equal(envelopeCounts.open, 0);
  const suspendedAfterRetry = await persistedRows(suspendedSeed.tenantId, suspendedAdmission.runId);
  assert.equal(suspendedAfterRetry.snapshots.length, 0);
  assert.equal(suspendedAfterRetry.artifacts.length, 0);

  // 2. Use a separate authorized run to commit requirements, reconstruct the
  // repository, and verify byte and digest equality without a second load.
  const authorizedSeed = await fixture.seedBinding();
  const authorizedAdmission = await admitRun(fixture, authorizedSeed);
  const authorizedRequest = {
    tenantId: authorizedSeed.tenantId,
    runId: authorizedAdmission.runId,
    expectedHeadSha: HEAD_SHA,
    budgetBytes: BUDGET_BYTES,
  };

  const authorizedItems = [
    {
      id: 'REQ-2',
      text: 'Second canary requirement: preserve digest equality across repository reconstruction.',
    },
    {
      id: 'REQ-1',
      text: 'First canary requirement: verify installation authority before context reuse.',
    },
  ];
  const expectedSourceDigest = sha256(JSON.stringify(authorizedItems));
  let authorizedLoadCalls = 0;
  const authorizedLoader = {
    async load(binding) {
      authorizedLoadCalls++;
      assert.equal(Object.isFrozen(binding), true);
      assert.deepEqual(binding, {
        tenantId: authorizedSeed.tenantId,
        runId: authorizedAdmission.runId,
        snapshotId: authorizedAdmission.snapshotId,
        headSha: HEAD_SHA,
      });
      return buildRequirementsSection(binding, authorizedItems);
    },
  };

  const committed = await consumeSharedPrContext(
    reader,
    firstRepository,
    authorizedRequest,
    undefined,
    authorizedLoader,
  );
  assert.equal(authorizedLoadCalls, 1);
  assert.equal(envelopeCounts.seal, 1);
  assert.equal(envelopeCounts.open, 0);
  assert.equal(committed.formatVersion, 1);
  assert.equal(committed.byteLength, Buffer.byteLength(committed.encodedContext, 'utf8'));
  assert.equal(committed.contextHash, sha256(committed.encodedContext));
  assert.equal(committed.encodedContext.startsWith(CONTEXT_DOMAIN), true);

  const committedBody = JSON.parse(committed.encodedContext.slice(CONTEXT_DOMAIN.length));
  assert.equal(committedBody.captureContentHash, authorizedAdmission.contentHash);
  assert.deepEqual(committedBody.auxiliary.requirements, {
    formatVersion: 1,
    status: 'complete',
    tenantId: authorizedSeed.tenantId,
    runId: authorizedAdmission.runId,
    snapshotId: authorizedAdmission.snapshotId,
    headSha: HEAD_SHA,
    sourceId: SOURCE_ID,
    sourceDigest: expectedSourceDigest,
    items: [
      {
        id: 'REQ-1',
        text: 'First canary requirement: verify installation authority before context reuse.',
      },
      {
        id: 'REQ-2',
        text: 'Second canary requirement: preserve digest equality across repository reconstruction.',
      },
    ],
  });
  assert.equal(committedBody.auxiliary.symbols.status, 'partial');
  assert.equal(
    committedBody.auxiliary.symbols.items.some((item) => item.label === 'authorized'),
    true,
  );
  assert.equal(committedBody.auxiliary.evidence.status, 'unknown');

  const committedPersisted = await persistedRows(
    authorizedSeed.tenantId,
    authorizedAdmission.runId,
  );
  assert.equal(committedPersisted.snapshots.length, 1);
  assert.equal(committedPersisted.artifacts.length, 1);
  const snapshotRow = committedPersisted.snapshots[0];
  const artifactRow = committedPersisted.artifacts[0];
  assert.equal(snapshotRow.head_sha, HEAD_SHA);
  assert.equal(snapshotRow.content_hash, committed.contextHash);
  assert.equal(artifactRow.head_sha, HEAD_SHA);
  assert.equal(artifactRow.context_snapshot_id, snapshotRow.id);
  assert.equal(artifactRow.content_hash, committed.contextHash);
  assert.equal(artifactRow.byte_length, committed.byteLength);
  const storedCiphertext = Buffer.from(artifactRow.ciphertext);
  assert.equal(storedCiphertext.includes(Buffer.from('First canary requirement')), false);
  assert.equal(storedCiphertext.includes(Buffer.from(FILE_CONTENT)), false);

  const reconstructedRepository = createSharedContextArtifactRepository(
    restrictedDatabase,
    envelope,
    EXPIRES_AT,
  );
  const noReloadLoader = {
    async load() {
      authorizedLoadCalls++;
      throw new Error('requirements loader must not run on replay');
    },
  };
  const replayed = await consumeSharedPrContext(
    reader,
    reconstructedRepository,
    authorizedRequest,
    undefined,
    noReloadLoader,
  );
  assert.equal(authorizedLoadCalls, 1);
  assert.equal(envelopeCounts.seal, 1);
  assert.equal(envelopeCounts.open, 1);
  assert.equal(replayed.formatVersion, committed.formatVersion);
  assert.equal(replayed.byteLength, committed.byteLength);
  assert.equal(replayed.contextHash, committed.contextHash);
  assert.equal(replayed.encodedContext, committed.encodedContext);
  assert.equal(
    Buffer.compare(
      Buffer.from(replayed.encodedContext, 'utf8'),
      Buffer.from(committed.encodedContext, 'utf8'),
    ),
    0,
  );
  assert.equal(sha256(replayed.encodedContext), committed.contextHash);

  const afterReplayPersisted = await persistedRows(
    authorizedSeed.tenantId,
    authorizedAdmission.runId,
  );
  assert.equal(afterReplayPersisted.snapshots.length, 1);
  assert.equal(afterReplayPersisted.artifacts.length, 1);
  assert.equal(afterReplayPersisted.artifacts[0].context_snapshot_id, snapshotRow.id);
  assert.equal(afterReplayPersisted.artifacts[0].content_hash, committed.contextHash);
  assert.equal(
    Buffer.compare(Buffer.from(afterReplayPersisted.artifacts[0].ciphertext), storedCiphertext),
    0,
  );

  // 3. Revoke installation authority before another read and prove cached bytes
  // cannot be returned or decrypted, while persisted rows stay immutable.
  const suspendedAuthorized = await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('installations')} SET suspended_at=now() WHERE id=$1 RETURNING suspended_at`,
    [authorizedSeed.installationId],
  );
  assert.equal(suspendedAuthorized.rowCount, 1);

  await assert.rejects(
    consumeSharedPrContext(
      reader,
      reconstructedRepository,
      authorizedRequest,
      undefined,
      noReloadLoader,
    ),
    (error) => error instanceof AdmittedCaptureReaderError && error.reason === 'not_ready',
  );
  assert.equal(authorizedLoadCalls, 1);
  assert.equal(envelopeCounts.seal, 1);
  assert.equal(envelopeCounts.open, 1);

  // Also prove revocation by removing the repository-installation binding
  // denies reads from a freshly reconstructed repository without opening ciphertext.
  await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('installations')} SET suspended_at=NULL WHERE id=$1`,
    [authorizedSeed.installationId],
  );
  const removedBinding = await fixture.postgres.admin.query(
    `DELETE FROM ${fixture.table('repository_installation_bindings')}
     WHERE tenant_id=$1 AND repository_id=$2 AND installation_id=$3 AND app_namespace='review'`,
    [authorizedSeed.tenantId, authorizedSeed.repositoryId, authorizedSeed.installationId],
  );
  assert.equal(removedBinding.rowCount, 1);

  const postRevokeRepository = createSharedContextArtifactRepository(
    restrictedDatabase,
    envelope,
    EXPIRES_AT,
  );
  await assert.rejects(
    consumeSharedPrContext(
      reader,
      postRevokeRepository,
      authorizedRequest,
      undefined,
      noReloadLoader,
    ),
    (error) => error instanceof AdmittedCaptureReaderError && error.reason === 'not_ready',
  );
  assert.equal(authorizedLoadCalls, 1);
  assert.equal(envelopeCounts.seal, 1);
  assert.equal(envelopeCounts.open, 1);

  const postRevokePersisted = await persistedRows(
    authorizedSeed.tenantId,
    authorizedAdmission.runId,
  );
  assert.equal(postRevokePersisted.snapshots.length, 1);
  assert.equal(postRevokePersisted.artifacts.length, 1);
  assert.equal(
    Buffer.compare(Buffer.from(postRevokePersisted.artifacts[0].ciphertext), storedCiphertext),
    0,
  );

  // Verify cross-tenant denial and restricted-role write boundaries.
  await assert.rejects(
    consumeSharedPrContext(
      reader,
      postRevokeRepository,
      { ...authorizedRequest, tenantId: suspendedSeed.tenantId },
      undefined,
      noReloadLoader,
    ),
    (error) => error instanceof AdmittedCaptureReaderError && error.reason === 'not_ready',
  );
  assert.equal(envelopeCounts.open, 1);

  await assert.rejects(
    restrictedDatabase.transaction(authorizedSeed.tenantId, (queries) =>
      queries.query('UPDATE shared_context_artifacts SET byte_length=$1 WHERE review_run_id=$2', [
        1,
        authorizedAdmission.runId,
      ]),
    ),
    (error) => error instanceof TenantDatabaseError,
  );
  await assert.rejects(
    restrictedDatabase.transaction(authorizedSeed.tenantId, (queries) =>
      queries.query('UPDATE installations SET suspended_at=NULL WHERE id=$1', [
        authorizedSeed.installationId,
      ]),
    ),
    (error) => error instanceof TenantDatabaseError,
  );

  process.stdout.write('stored requirements authority replay passed\n');
} finally {
  envelopeKey.fill(0);
  for (const resource of [reader, restrictedDatabase, fixture]) {
    if (!resource) continue;
    try {
      await resource.close();
    } catch (error) {
      closeError ??= error;
    }
  }
}
if (closeError) throw closeError;
