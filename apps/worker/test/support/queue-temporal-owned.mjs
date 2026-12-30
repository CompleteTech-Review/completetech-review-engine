import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { fork, spawn } from 'node:child_process';
import { createHash, createHmac, generateKeyPairSync, randomUUID, verify } from 'node:crypto';
import { mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { connect as connectSocket, createServer as createTcpServer } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, URL } from 'node:url';
import { Client, Connection, defaultPayloadConverter } from '@temporalio/client';
import { createLocalQueue } from '@ctr/queue';
import { openTenantDatabase } from '../../../../packages/db/src/tenant-database.ts';
import { openWorkflowConsumerRouting } from '../../../../packages/db/src/workflow-consumer-routing.ts';
import { openWorkflowHandoffStore } from '../../../../packages/db/src/workflow-handoff.ts';
import { readReviewReadinessInternal } from '../../../../packages/github-app/src/review-readiness.ts';
import { createAdmissionCaptureClientInternal } from '../../../../packages/github-app/src/admission-capture.ts';
import { startWorkflowHandoffFixture } from '../../../../packages/db/test/support/workflow-handoff-fixture.ts';
import { createSnapshotAdmissionServiceInternal } from '../../src/admit-snapshot.ts';
import { createQueueOrchestrator } from '../../src/queue-orchestrator.ts';
import {
  createSdkTemporalHandoffPort,
  createTemporalHandoffClient,
} from '../../src/temporal-handoff.ts';
import { cleanOwnedProcessExit, watchOwnedProcess } from './owned-process-lifecycle.ts';
import { queueDiagnostic, sendQueueDiagnostic } from './queue-diagnostics.mjs';
import { qualifyTransportFaults } from './review-transport-faults.mjs';
import { createQueueMockExecutionCredential } from './queue-mock-execution-role.mjs';
import { assertStoredPublication } from './assert-stored-publication.mjs';

// Use the SDK owned by the queue package, rather than relying on an undeclared
// transitive root installation in the worker workspace.
const queueRequire = createRequire(
  new URL('../../../../packages/queue/package.json', import.meta.url),
);
const { CreateQueueCommand, DeleteQueueCommand, SQSClient } = queueRequire('@aws-sdk/client-sqs');

/** A real consumer process paused after accepted start but before DB confirmation. */
async function runCrashConsumer() {
  assert.ok(process.send && process.connected);
  const halt = new globalThis.AbortController();
  const abort = () => halt.abort();
  process.once('disconnect', abort);
  process.once('SIGTERM', abort);
  let database;
  let routing;
  let queue;
  let temporal;
  let connection;
  const safety = setTimeout(() => halt.abort(), 60_000);
  try {
    const config = await new Promise((resolve, reject) => {
      process.once('message', resolve);
      halt.signal.addEventListener('abort', () => reject(new Error('Owned consumer stopped')), {
        once: true,
      });
    });
    assert.equal(config.kind, 'owned-consumer');
    database = openTenantDatabase({
      connectionString: config.databaseUrl,
      schema: config.schema,
      transactionTimeoutMs: 30_000,
    });
    routing = openWorkflowConsumerRouting({
      connectionString: config.metadataUrl,
      schema: config.schema,
    });
    queue = createLocalQueue(config.queue);
    connection = await Connection.connect({
      address: config.address,
      connectTimeout: '10s',
      interceptors: [],
    });
    const client = new Client({ connection, namespace: config.topology.namespace });
    temporal = createTemporalHandoffClient(
      createSdkTemporalHandoffPort(client, connection, config.topology.namespace),
    );
    const acquisition = (url, options) => {
      const source = new URL(String(url));
      assert.equal(source.origin, 'https://api.github.com');
      assert.equal(options.redirect, 'manual');
      return globalThis.fetch(
        new URL(`${source.pathname}${source.search}`, config.githubOrigin),
        options,
      );
    };
    const admission = createSnapshotAdmissionServiceInternal(
      { tenantId: config.tenantId, connectionString: config.databaseUrl, schema: config.schema },
      database,
      (binding) =>
        createAdmissionCaptureClientInternal(binding, config.appEnvironment, acquisition),
    );
    const consumer = createQueueOrchestrator({
      tenantId: config.tenantId,
      topology: config.topology,
      queue: queue.queue,
      store: openWorkflowHandoffStore(database, routing, { tenantId: config.tenantId }),
      admission,
      temporal: {
        async ensureStarted(handoff, signal) {
          const started =
            config.checkpoint === 'before-request'
              ? undefined
              : await temporal.ensureStarted(handoff, signal);
          process.send({
            kind: started ? 'accepted-before-confirmation' : 'attempted-before-request',
            referenceId: handoff.referenceId,
            runId: handoff.runId,
            ...(started ? { temporalRunId: started.temporalRunId } : {}),
          });
          // Deliberately retain this actual consumer at the checkpoint. The parent
          // kills only this exact fork after observing the real accepted run.
          await new Promise((resolve, reject) => {
            halt.signal.addEventListener(
              'abort',
              () => reject(new Error('Owned consumer stopped')),
              { once: true },
            );
            if (halt.signal.aborted) reject(new Error('Owned consumer stopped'));
          });
          return started;
        },
      },
    });
    await consumer.pollOnce(halt.signal);
    throw new Error('Owned crash checkpoint was not reached');
  } finally {
    clearTimeout(safety);
    halt.abort();
    const settled = await Promise.allSettled([
      temporal?.close(),
      routing?.close(),
      database?.close(),
    ]);
    queue?.close();
    // temporal owns the shared client connection after construction.
    if (!temporal) await connection?.close();
    process.removeListener('disconnect', abort);
    process.removeListener('SIGTERM', abort);
    if (settled.some((result) => result.status === 'rejected')) process.exitCode = 1;
  }
}

if (process.argv[2] === '--crash-consumer') {
  try {
    await runCrashConsumer();
  } catch {
    process.exitCode = 1;
  }
  if (process.connected) process.disconnect();
  process.exit(process.exitCode ?? 0);
}

// This is an explicitly synthetic local integration. GitHub protocol responses
// are owned HTTP fixtures; PostgreSQL, SQS, Temporal, capture, admission, the
// pipeline, composer, evidence writer and queue acknowledgement are real.
const BINARY_SHA256 = '6968c86c97d91d4b49e19c0c9b0842bfb5eb2d356f22b989006d1e09164eab5b';
const stop = new globalThis.AbortController();
const interrupted = () => stop.abort();
process.once('SIGINT', interrupted);
process.once('SIGTERM', interrupted);
process.once('disconnect', interrupted);
const root = await mkdtemp(join(tmpdir(), 'ctr-queue-join-'));
const mode = process.argv[2] ?? 'roundtrip';
assert.ok(mode === 'roundtrip' || mode === 'lease-retry');
const namespace = `ctr-reference-${randomUUID()}`;
const topology = {
  namespace,
  orchestratorQueue: 'owned-orchestration',
  agentQueue: 'owned-agents',
};
const sourceCanary = `queue-source-canary-${randomUUID()}`;
const token = 'ghs_41_' + 'a'.repeat(180) + '.' + 'b-'.repeat(90) + '.' + 'c_'.repeat(80);
const headSha = 'a'.repeat(40);
const baseSha = 'b'.repeat(40);
const mergeBaseSha = 'c'.repeat(40);
const sourceFiles = [
  { filename: 'src/safe.ts', content: `// ${sourceCanary}\nexport const safe = true;\n` },
  { filename: 'src/safe.test.ts', content: 'export const covered = true;\n' },
]
  .sort((a, b) => (a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0))
  .map((file) => {
    const bytes = Buffer.from(file.content);
    return {
      ...file,
      sha: createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'),
    };
  });
const diff = sourceFiles
  .map((file) => {
    const lines = file.content.trimEnd().split('\n');
    return `diff --git a/${file.filename} b/${file.filename}\n--- /dev/null\n+++ b/${file.filename}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join('\n')}\n`;
  })
  .join('');
const bindings = new Map();
const draftRepositories = new Set();
const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const privateKeyPath = join(root, 'app.pem');
const appEnvironment = {
  CTR_REVIEW_APP_CLIENT_ID: 'Iv1.ownedqueue',
  CTR_REVIEW_APP_PRIVATE_KEY_PATH: privateKeyPath,
};
let fixture;
let server;
let origin;
let protocolFailure;
let acquisitionRequests = 0;
let temporalServer;
let temporalLifecycle;
let temporalLog;
let connection;
let bridge;
const bridgeSockets = new Set();
let workerProcess;
let apiProcess;
const consumerChildren = new Set();
let queueAdmin;
let queueUrl;
let localQueue;
const handoffClients = [];
let operationFailure;
let cleanupFailure = false;
let cleanupException;
let cleanupExceptionCaught = false;
let phase = 'setup';
let operationDiagnostic;
let cleanupDiagnostic;
function report(kind, category, details = {}) {
  const diagnostic = queueDiagnostic({
    kind,
    phase: kind === 'cleanup' ? 'cleanup' : phase,
    category,
    ...(Number.isInteger(details.code) && details.code >= 0 && details.code <= 255
      ? { code: details.code }
      : {}),
    ...(['SIGTERM', 'SIGKILL', 'SIGINT', 'SIGABRT', 'SIGSEGV', 'SIGHUP'].includes(details.signal)
      ? { signal: details.signal }
      : {}),
  });
  if (!diagnostic || (kind === 'operation' ? operationDiagnostic : cleanupDiagnostic)) return;
  if (kind === 'operation') operationDiagnostic = diagnostic;
  else cleanupDiagnostic = diagnostic;
  try {
    if (process.connected && process.send)
      sendQueueDiagnostic(process.send.bind(process), diagnostic);
  } catch {
    // Diagnostics must never replace the fixture failure.
  }
}
function failedCleanup(category = 'cleanup-failure', details = {}) {
  cleanupFailure = true;
  report('cleanup', category, details);
}

function check() {
  if (stop.signal.aborted) throw new Error('Owned queue test stopped');
}

async function freePort() {
  const socket = createTcpServer();
  await new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', resolve);
  });
  const port = socket.address().port;
  await new Promise((resolve, reject) =>
    socket.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

/** Transparent byte relay only; PostgreSQL authentication and SQL stay real. */
async function postgresBridge() {
  const socketPath = join(
    String(fixture.postgres.worker.options.host),
    `.s.PGSQL.${fixture.postgres.worker.options.port}`,
  );
  bridge = createTcpServer((incoming) => {
    const upstream = connectSocket({ path: socketPath });
    bridgeSockets.add(incoming);
    bridgeSockets.add(upstream);
    const closePair = () => {
      incoming.destroy();
      upstream.destroy();
    };
    incoming.once('error', closePair);
    upstream.once('error', closePair);
    incoming.once('close', () => {
      bridgeSockets.delete(incoming);
      upstream.destroy();
    });
    upstream.once('close', () => {
      bridgeSockets.delete(upstream);
      incoming.destroy();
    });
    incoming.pipe(upstream).pipe(incoming);
  });
  bridge.maxConnections = 16;
  await new Promise((resolve, reject) => {
    bridge.once('error', reject);
    bridge.listen(0, '127.0.0.1', resolve);
  });
  return (source) => {
    const url = new URL(source);
    url.hostname = '127.0.0.1';
    url.port = String(bridge.address().port);
    url.search = '';
    return url.href;
  };
}

async function waitForPollers() {
  const expires = Date.now() + 40_000;
  while (Date.now() < expires) {
    check();
    if (workerProcess?.result) throw new Error('Supported worker failed before readiness');
    const responses = await connection.withDeadline(Date.now() + 1500, () =>
      Promise.all([
        connection.workflowService.describeTaskQueue({
          namespace,
          taskQueue: { name: topology.orchestratorQueue },
          taskQueueType: 1,
        }),
        connection.workflowService.describeTaskQueue({
          namespace,
          taskQueue: { name: topology.agentQueue },
          taskQueueType: 2,
        }),
      ]),
    );
    if (responses.every((response) => (response.pollers?.length ?? 0) > 0)) return;
    await delay(100, undefined, { signal: stop.signal });
  }
  throw new Error('Supported workers did not begin polling');
}

function childEnvironment(values) {
  return { PATH: process.env.PATH, TMPDIR: root, LANG: 'C.UTF-8', ...values };
}

/** Every child is directly owned; an unexpected close aborts this fixture. */
function ownChild(child, { mayComplete = false } = {}) {
  const record = {
    child,
    mayComplete,
    expected: false,
    result: undefined,
    forced: false,
    stdout: '',
    stderr: '',
    bytes: 0,
    closed: undefined,
  };
  record.closed = new Promise((resolve) => {
    child.once('error', () => {
      report('operation', 'child-launch');
      operationFailure ??= new Error('Owned executable could not start');
      stop.abort();
    });
    child.once('close', (code, signal) => {
      record.result = { code, signal };
      if (!record.expected && (!mayComplete || code !== 0 || signal)) {
        report('operation', signal ? 'child-signal' : 'child-exit', { code, signal });
        operationFailure ??= new Error('Owned executable exited unexpectedly');
        stop.abort();
      }
      resolve(record.result);
    });
  });
  for (const key of ['stdout', 'stderr'])
    child[key]?.on('data', (chunk) => {
      record.bytes += chunk.byteLength;
      if (record.bytes > 128_000) {
        report('operation', 'child-output-limit');
        operationFailure ??= new Error('Owned executable output exceeded its bound');
        stop.abort();
        return;
      }
      record[key] += chunk.toString('utf8');
    });
  consumerChildren.add(record);
  return record;
}

function executable(relative, args, environment, options) {
  return ownChild(
    spawn(process.execPath, [fileURLToPath(new URL(relative, import.meta.url)), ...args], {
      env: childEnvironment(environment),
      stdio: ['ignore', 'pipe', 'pipe'],
    }),
    options,
  );
}

async function stopChild(record, expected = [0]) {
  if (!record) return;
  if (record.result) {
    if (!record.mayComplete || record.result.signal || !expected.includes(record.result.code))
      failedCleanup();
    consumerChildren.delete(record);
    return;
  }
  record.expected = true;
  record.child.kill('SIGTERM');
  const timer = setTimeout(() => {
    record.forced = true;
    failedCleanup();
    record.child.kill('SIGKILL');
  }, 30_000);
  try {
    const result = await record.closed;
    if (record.forced || result.signal || !expected.includes(result.code)) failedCleanup();
  } finally {
    clearTimeout(timer);
    consumerChildren.delete(record);
  }
}

async function completedChild(record, timeoutMs = 30_000) {
  const timer = setTimeout(() => {
    report('operation', 'command-deadline');
    operationFailure ??= new Error('Owned command deadline exceeded');
    stop.abort();
    record.child.kill('SIGTERM');
  }, timeoutMs);
  try {
    const result = await record.closed;
    assert.deepEqual(result, { code: 0, signal: null });
    assert.ok(!record.stdout.includes(sourceCanary) && !record.stderr.includes(sourceCanary));
    assert.ok(!record.stdout.includes(token) && !record.stderr.includes(token));
    consumerChildren.delete(record);
    return record.stdout
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .at(-1);
  } finally {
    clearTimeout(timer);
  }
}

async function waitForApi(address) {
  const expires = Date.now() + 10_000;
  while (Date.now() < expires) {
    check();
    if (apiProcess.result) throw new Error('Owned ingress executable failed before readiness');
    try {
      const response = await globalThis.fetch(`${address}/healthz`, {
        signal: globalThis.AbortSignal.any([stop.signal, globalThis.AbortSignal.timeout(500)]),
      });
      if (response.status === 200) return;
      await response.body?.cancel();
    } catch {
      /* Only this bounded owned loopback endpoint is polled. */
    }
    await delay(100, undefined, { signal: stop.signal });
  }
  throw new Error('Owned ingress executable did not become ready');
}

async function produceReference(
  binding,
  apiAddress,
  secret,
  { deliveryId = randomUUID(), action = 'opened', draft = false } = {},
) {
  bindings.set(binding.githubInstallationId, binding);
  const raw = Buffer.from(
    JSON.stringify({
      action,
      number: 7,
      installation: { id: binding.githubInstallationId },
      repository: { id: binding.githubRepositoryId },
      pull_request: { number: 7, state: 'open', draft, head: { sha: headSha } },
    }),
  );
  const response = await globalThis.fetch(`${apiAddress}/github/webhooks/review`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-github-event': 'pull_request',
      'x-github-delivery': deliveryId,
      'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`,
    },
    body: raw,
    signal: globalThis.AbortSignal.any([stop.signal, globalThis.AbortSignal.timeout(10_000)]),
  });
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { status: 'queued' });
  const rows = await fixture.postgres.admin.query(
    `SELECT o.id,o.state,d.raw_body FROM ${fixture.table('webhook_outbox')} o JOIN ${fixture.table('webhook_deliveries')} d ON d.id=o.delivery_id AND d.tenant_id=o.tenant_id WHERE d.tenant_id=$1 AND d.delivery_id=$2`,
    [binding.tenantId, deliveryId],
  );
  assert.equal(rows.rows.length, 1);
  assert.equal(rows.rows[0].state, 'queued');
  assert.deepEqual(rows.rows[0].raw_body, raw);
  return { version: 1, id: rows.rows[0].id };
}

async function crashAtCheckpoint(configuration, checkpoint) {
  const child = fork(fileURLToPath(import.meta.url), ['--crash-consumer'], {
    execPath: process.execPath,
    execArgv: ['--import', 'tsx'],
    env: childEnvironment({}),
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const record = ownChild(child);
  const result = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('Owned crash checkpoint was not reached')),
      45_000,
    );
    child.once('message', (message) => {
      clearTimeout(timer);
      resolve(message);
    });
    void record.closed.then(() => {
      clearTimeout(timer);
      reject(new Error('Owned crash consumer closed before checkpoint'));
    });
    child.send({ ...configuration, kind: 'owned-consumer', checkpoint });
  });
  assert.equal(
    result.kind,
    checkpoint === 'before-request' ? 'attempted-before-request' : 'accepted-before-confirmation',
  );
  // Intentional crash injection is distinct from cleanup escalation. It is
  // allowed only after the actual committed/accepted checkpoint was observed.
  record.expected = true;
  child.kill('SIGKILL');
  assert.deepEqual(await record.closed, { code: null, signal: 'SIGKILL' });
  consumerChildren.delete(record);
  return result;
}

function verifyApp(value) {
  assert.equal(typeof value, 'string');
  assert.ok(value.startsWith('Bearer '));
  const [header, payload, signature, extra] = value.slice(7).split('.');
  assert.equal(extra, undefined);
  assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url')), { alg: 'RS256', typ: 'JWT' });
  const claims = JSON.parse(Buffer.from(payload, 'base64url'));
  assert.equal(claims.iss, appEnvironment.CTR_REVIEW_APP_CLIENT_ID);
  const now = Math.floor(Date.now() / 1000);
  assert.ok(claims.iat >= now - 65 && claims.iat <= now - 55);
  assert.ok(claims.exp > now && claims.exp - claims.iat <= 600);
  assert.ok(
    verify(
      'RSA-SHA256',
      Buffer.from(`${header}.${payload}`),
      pair.publicKey,
      Buffer.from(signature, 'base64url'),
    ),
  );
}

async function respond(request, response) {
  acquisitionRequests++;
  const url = new URL(request.url, origin);
  const json = (body, status = 200) => {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body));
  };
  if (url.pathname === '/app') {
    verifyApp(request.headers.authorization);
    json({ id: 41 });
    return;
  }
  const mint = /^\/app\/installations\/([1-9][0-9]*)\/access_tokens$/.exec(url.pathname);
  if (mint) {
    assert.equal(request.method, 'POST');
    verifyApp(request.headers.authorization);
    const binding = bindings.get(Number(mint[1]));
    assert.ok(binding);
    let body = '';
    for await (const chunk of request) {
      body += chunk;
      assert.ok(Buffer.byteLength(body) <= 16384);
    }
    assert.deepEqual(JSON.parse(body), {
      repository_ids: [binding.githubRepositoryId],
      permissions: { contents: 'read', pull_requests: 'read' },
    });
    json(
      {
        token,
        expires_at: new Date(Date.now() + 3600000).toISOString(),
        permissions: { contents: 'read', pull_requests: 'read', metadata: 'read' },
        repositories: [{ id: binding.githubRepositoryId }],
      },
      201,
    );
    return;
  }
  assert.equal(request.method, 'GET');
  assert.equal(request.headers.authorization, `Bearer ${token}`);
  const binding = [...bindings.values()].find((value) =>
    url.pathname.startsWith(`/repos/${value.owner}/${value.repo}/`),
  );
  assert.ok(binding);
  const prefix = `/repos/${binding.owner}/${binding.repo}`;
  if (url.pathname === `${prefix}/pulls/7`) {
    json({
      number: 7,
      title: 'Owned queued pull request',
      user: { login: 'fixture-author' },
      state: 'open',
      merged: false,
      draft: draftRepositories.has(binding.githubRepositoryId),
      changed_files: sourceFiles.length,
      base: { sha: baseSha, ref: 'main', repo: { id: binding.githubRepositoryId } },
      head: { sha: headSha, ref: 'topic' },
    });
  } else if (url.pathname === `${prefix}/compare/${baseSha}...${headSha}`) {
    assert.equal(url.search, '?per_page=1');
    if (request.headers.accept === 'application/vnd.github.diff') {
      response.writeHead(200, { 'content-type': 'text/plain' });
      response.end(diff);
    } else
      json({
        base_commit: { sha: baseSha },
        merge_base_commit: { sha: mergeBaseSha },
        files: sourceFiles.map((file) => ({
          filename: file.filename,
          status: 'added',
          sha: file.sha,
          additions: file.content.trimEnd().split('\n').length,
          deletions: 0,
          changes: file.content.trimEnd().split('\n').length,
        })),
      });
  } else {
    const file = sourceFiles.find((value) => url.pathname === `${prefix}/git/blobs/${value.sha}`);
    assert.ok(file);
    json({
      sha: file.sha,
      size: Buffer.byteLength(file.content),
      encoding: 'base64',
      content: Buffer.from(file.content).toString('base64'),
    });
  }
}

async function transport(input, options) {
  const url = new URL(String(input));
  assert.equal(url.origin, 'https://api.github.com');
  assert.equal(options.redirect, 'manual');
  return globalThis.fetch(new URL(`${url.pathname}${url.search}`, origin), options);
}

async function seedReference(binding, queued = true) {
  bindings.set(binding.githubInstallationId, binding);
  const deliveryId = randomUUID();
  const payload = {
    action: 'opened',
    number: 7,
    installation: { id: binding.githubInstallationId },
    repository: { id: binding.githubRepositoryId },
    pull_request: { number: 7, state: 'open', draft: false, head: { sha: headSha } },
  };
  const raw = Buffer.from(JSON.stringify(payload));
  const saved = await fixture.postgres.admin.query(
    `INSERT INTO ${fixture.table('webhook_deliveries')}(tenant_id,app_slug,delivery_id,event,action,payload,signature_valid,installation_id,github_app_id,raw_body,raw_sha256,retained_headers,key_generation) VALUES($1,'review',$2,'pull_request','opened',$3,true,$4,41,$5,$6,$7,'current') RETURNING id`,
    [
      binding.tenantId,
      deliveryId,
      payload,
      binding.installationId,
      raw,
      createHash('sha256').update(raw).digest('hex'),
      {
        'content-type': 'application/json',
        'x-github-delivery': deliveryId,
        'x-github-event': 'pull_request',
      },
    ],
  );
  const outbox = await fixture.postgres.admin.query(
    `INSERT INTO ${fixture.table('webhook_outbox')}(tenant_id,delivery_id,installation_id,app_namespace,state,queued_at) VALUES($1,$2,$3,'review',$4,CASE WHEN $4='queued' THEN now() ELSE NULL END) RETURNING id`,
    [binding.tenantId, saved.rows[0].id, binding.installationId, queued ? 'queued' : 'pending'],
  );
  return { version: 1, id: outbox.rows[0].id };
}

function historyText(value) {
  const output = [];
  const visit = (node) => {
    if (node instanceof Uint8Array) output.push(Buffer.from(node).toString('utf8'));
    else if (typeof node === 'string') output.push(node);
    else if (Array.isArray(node)) for (const child of node) visit(child);
    else if (node && typeof node === 'object')
      for (const child of Object.values(node)) visit(child);
  };
  visit(value);
  return output.join('\n');
}

async function completed(client, handedOff, expectedTenantId, expectedIdentity) {
  const handle = client.workflow.getHandle(handedOff.workflowId, handedOff.temporalRunId);
  const deadline = Date.now() + 45000;
  let evidence;
  while (Date.now() < deadline) {
    check();
    evidence = (
      await fixture.postgres.admin.query(
        `SELECT * FROM ${fixture.table('review_execution_evidence')} WHERE review_run_id=$1`,
        [handedOff.runId],
      )
    ).rows[0];
    if (evidence) break;
    await delay(100, undefined, { signal: stop.signal });
  }
  assert.ok(evidence, 'Actual worker did not persist a receipt');
  if (expectedIdentity) assertStoredPublication(evidence, expectedIdentity);
  assert.ok(evidence.input_document.files.some((file) => file.content.includes(sourceCanary)));
  const result = await connection.withDeadline(Date.now() + 10000, () =>
    connection.withAbortSignal(stop.signal, () => handle.result()),
  );
  assert.equal(result.status, 'completed');
  assert.equal(result.evidenceDigest, evidence.evidence_digest);
  const history = await connection.withDeadline(Date.now() + 10000, () => handle.fetchHistory());
  assert.ok(history.events.length >= 5 && history.events.length < 200);
  const started = history.events[0].workflowExecutionStartedEventAttributes;
  assert.ok(started);
  const input = defaultPayloadConverter.fromPayload(started.input.payloads[0]);
  assert.deepEqual(
    Object.keys(input).sort(),
    [
      'contractVersion',
      'tenantId',
      'repository',
      'pullRequestNumber',
      'headSha',
      'persistedRunId',
      'snapshotId',
      'contentHash',
      'agentTaskQueue',
    ].sort(),
  );
  assert.equal(input.tenantId, expectedTenantId);
  assert.equal(input.persistedRunId, handedOff.runId);
  assert.equal(input.agentTaskQueue, topology.agentQueue);
  if (expectedIdentity) assert.equal(input.headSha, expectedIdentity.headSha);
  const text = historyText(history);
  assert.ok(!text.includes(sourceCanary));
  assert.ok(!text.includes(token));
  assert.ok(!text.includes('export const safe'));
  assert.ok(text.includes(handedOff.runId));
  return evidence;
}

try {
  await writeFile(privateKeyPath, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), {
    mode: 0o600,
  });
  assert.equal(process.platform, 'linux', 'Pinned host Temporal fixture requires Linux');
  const binary = process.env.CTR_TEMPORAL_CLI;
  assert.ok(binary, 'CTR_TEMPORAL_CLI is required for the explicit service test');
  assert.equal(
    createHash('sha256')
      .update(await readFile(binary))
      .digest('hex'),
    BINARY_SHA256,
  );
  const endpoint = new URL(process.env.CTR_QUEUE_JOIN_SQS_ENDPOINT ?? '');
  assert.equal(endpoint.protocol, 'http:');
  assert.ok(['127.0.0.1', '[::1]'].includes(endpoint.hostname));
  assert.ok(Number(endpoint.port) >= 1024);
  assert.equal(endpoint.pathname, '/');
  assert.equal(endpoint.username + endpoint.password + endpoint.search + endpoint.hash, '');
  const address = `127.0.0.1:${await freePort()}`;
  temporalLog = await open(join(root, 'temporal.log'), 'wx', 0o600);
  // Linux parent-death protection prevents an abruptly killed fixture owner from
  // leaving its exact server running. No arbitrary PID scan or signal is used.
  const launch =
    'import ctypes,os,signal,sys\nexpected=int(sys.argv[1])\nlibc=ctypes.CDLL(None,use_errno=True)\nif libc.prctl(1,signal.SIGTERM,0,0,0)!=0 or os.getppid()!=expected: raise SystemExit(1)\nos.execv(sys.argv[2],sys.argv[2:])\n';
  temporalServer = spawn(
    'python3',
    [
      '-c',
      launch,
      String(process.pid),
      binary,
      '--disable-config-env',
      '--disable-config-file',
      'server',
      'start-dev',
      '--ip',
      '127.0.0.1',
      '--port',
      address.split(':')[1],
      '--headless',
      '--namespace',
      namespace,
      '--db-filename',
      join(root, 'temporal.sqlite'),
      '--dynamic-config-value',
      'nexusoperation.enableStandalone=false',
    ],
    {
      env: { PATH: process.env.PATH, TMPDIR: root, LANG: 'C.UTF-8' },
      stdio: ['ignore', temporalLog.fd, temporalLog.fd],
    },
  );
  temporalLifecycle = watchOwnedProcess(temporalServer, () => {
    operationFailure ??= new Error('Owned Temporal lifecycle failed');
    stop.abort();
  });
  phase = 'temporal-ready';
  const readyBy = Date.now() + 40000;
  while (!connection && Date.now() < readyBy) {
    check();
    assert.equal(temporalServer.exitCode, null, 'Owned Temporal exited before readiness');
    try {
      connection = await Connection.connect({ address, connectTimeout: '1s', interceptors: [] });
    } catch {
      await delay(200, undefined, { signal: stop.signal });
    }
  }
  assert.ok(connection, 'Owned Temporal did not become ready');
  let namespaceReady = false;
  while (!namespaceReady && Date.now() < readyBy) {
    check();
    try {
      const description = await connection.withDeadline(Date.now() + 1000, () =>
        connection.workflowService.describeNamespace({ namespace }),
      );
      namespaceReady = description.namespaceInfo?.name === namespace;
    } catch {
      await delay(100, undefined, { signal: stop.signal });
    }
  }
  assert.equal(namespaceReady, true, 'Owned namespace did not become ready');
  const client = new Client({ connection, namespace });
  phase = 'fixture';
  fixture = await startWorkflowHandoffFixture();
  const firstBinding = await fixture.seedBinding();
  let firstReference;
  const { openWorkflowHandoffStore } =
    await import('../../../../packages/db/src/workflow-handoff.ts');
  const store = openWorkflowHandoffStore(fixture.database, fixture.routing, {
    tenantId: firstBinding.tenantId,
    readReviewReadiness: (binding, pullNumber, signal) =>
      readReviewReadinessInternal(binding, pullNumber, signal, appEnvironment, transport),
  });
  server = createServer((request, response) => {
    void respond(request, response).catch((error) => {
      protocolFailure ??= error;
      response.writeHead(500);
      response.end('Owned protocol failed');
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  origin = `http://127.0.0.1:${server.address().port}`;
  const admission = createSnapshotAdmissionServiceInternal(
    {
      tenantId: firstBinding.tenantId,
      connectionString: fixture.serviceConnectionString,
      schema: fixture.schema,
    },
    fixture.database,
    (binding) => createAdmissionCaptureClientInternal(binding, appEnvironment, transport),
  );
  queueAdmin = new SQSClient({
    endpoint: endpoint.origin,
    region: 'us-east-1',
    credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
    maxAttempts: 1,
    useQueueUrlAsEndpoint: false,
  });
  const created = await queueAdmin.send(
    new CreateQueueCommand({ QueueName: `ctr-queue-join-${randomUUID()}` }),
    {
      abortSignal: globalThis.AbortSignal.any([stop.signal, globalThis.AbortSignal.timeout(5000)]),
    },
  );
  assert.ok(created.QueueUrl);
  queueUrl = new URL(new URL(created.QueueUrl).pathname, endpoint).href;
  localQueue = createLocalQueue({
    endpoint: endpoint.origin,
    queueUrl,
    region: 'us-east-1',
    timeoutMs: 10000,
    maxAttempts: 1,
  });
  const mockExecutionCredential = await createQueueMockExecutionCredential(fixture);
  const tcpUrl = await postgresBridge();
  const databaseUrl = tcpUrl(fixture.serviceConnectionString);
  const mockDatabaseUrl = tcpUrl(mockExecutionCredential);
  const metadataUrl = tcpUrl(fixture.metadataConnectionString);
  const referenceEnvironment = {
    BILLING_MODE: 'disabled',
    CTR_QUEUE_REFERENCE_MODE: 'local-synthetic',
    CTR_QUEUE_TEMPORAL_ADDRESS: address,
    CTR_QUEUE_TEMPORAL_NAMESPACE: namespace,
    CTR_QUEUE_ORCHESTRATOR_TASK_QUEUE: topology.orchestratorQueue,
    CTR_QUEUE_AGENT_TASK_QUEUE: topology.agentQueue,
    CTR_REVIEW_EXECUTION_MODE: 'mock',
    CTR_MOCK_TENANT_ID: firstBinding.tenantId,
    CTR_MOCK_TENANT_DATABASE_URL: mockDatabaseUrl,
    CTR_MOCK_DATABASE_SCHEMA: fixture.schema,
    CTR_SNAPSHOT_TENANT_ID: firstBinding.tenantId,
    CTR_SNAPSHOT_TENANT_DATABASE_URL: databaseUrl,
    CTR_SNAPSHOT_DATABASE_SCHEMA: fixture.schema,
    CTR_QUEUE_METADATA_DATABASE_URL: metadataUrl,
    CTR_QUEUE_SQS_ENDPOINT: endpoint.origin,
    CTR_QUEUE_URL: queueUrl,
    CTR_QUEUE_REGION: 'us-east-1',
  };
  // These are the same compiled entrypoint and strict configuration used by the
  // supported command, not a manually assembled test-only Worker.create graph.
  workerProcess = executable('../../dist/run-reference-worker.js', [], referenceEnvironment);
  phase = 'worker-ready';
  await waitForPollers();
  const ingressPassword = randomUUID();
  await fixture.postgres.admin.query(
    `CREATE ROLE queue_join_ingress_meta LOGIN PASSWORD '${ingressPassword}'`,
  );
  await fixture.postgres.admin.query(
    `GRANT USAGE ON SCHEMA "${fixture.schema}" TO queue_join_ingress_meta`,
  );
  await fixture.postgres.admin.query(
    `GRANT SELECT ON ${fixture.table('webhook_installation_routes')},${fixture.table('webhook_dispatch_routes')} TO queue_join_ingress_meta`,
  );
  const ingressMetadata = new URL(databaseUrl);
  ingressMetadata.username = 'queue_join_ingress_meta';
  ingressMetadata.password = ingressPassword;
  const apiAddress = `http://127.0.0.1:${await freePort()}`;
  const webhookSecret = `owned-signed-queue-${randomUUID()}`;
  // Prevent a test checkout's optional dotenv from introducing unrelated keys.
  await assert.rejects(readFile(fileURLToPath(new URL('../../../../.env', import.meta.url))), {
    code: 'ENOENT',
  });
  apiProcess = executable('../../../api/dist/index.js', [], {
    NODE_ENV: 'test',
    HOST: '127.0.0.1',
    PORT: new URL(apiAddress).port,
    LOG_LEVEL: 'silent',
    BILLING_MODE: 'disabled',
    GITHUB_WEBHOOK_SECRET: webhookSecret,
    INGRESS_MODE: 'local-reference',
    INGRESS_TENANT_DATABASE_URL: databaseUrl,
    INGRESS_METADATA_DATABASE_URL: ingressMetadata.href,
    INGRESS_DATABASE_SCHEMA: fixture.schema,
    INGRESS_REVIEW_APP_ID: '41',
    INGRESS_PLANNER_APP_ID: '42',
    INGRESS_QUEUE_URL: queueUrl,
    INGRESS_QUEUE_REGION: 'us-east-1',
    INGRESS_LOCAL_ENDPOINT: endpoint.origin,
  });
  phase = 'api-ready';
  await waitForApi(apiAddress);
  const sdkPort = createSdkTemporalHandoffPort(client, connection, namespace);
  // The fixture owns this shared connection. Each handoff client still owns and
  // drains its own operation lifetime, without closing a sibling's transport.
  const temporal = createTemporalHandoffClient({ ...sdkPort, close: async () => {} });
  handoffClients.push(temporal);
  const consumer = createQueueOrchestrator({
    tenantId: firstBinding.tenantId,
    topology,
    queue: localQueue.queue,
    store,
    admission,
    temporal,
  });
  let first;
  if (mode === 'roundtrip') {
    phase = 'roundtrip';
    const reviewCounts = async () => {
      const result = await fixture.postgres.admin.query(
        `SELECT
        (SELECT count(*)::int FROM ${fixture.table('webhook_deliveries')} WHERE tenant_id=$1) AS deliveries,
        (SELECT count(*)::int FROM ${fixture.table('webhook_outbox')} WHERE tenant_id=$1) AS outbox,
        (SELECT count(*)::int FROM ${fixture.table('review_runs')} WHERE tenant_id=$1) AS runs,
        (SELECT count(*)::int FROM ${fixture.table('review_workflow_handoffs')} WHERE tenant_id=$1) AS handoffs,
        (SELECT count(*)::int FROM ${fixture.table('review_execution_evidence')} WHERE tenant_id=$1) AS evidence`,
        [firstBinding.tenantId],
      );
      return result.rows[0];
    };
    const readsBeforeDraft = acquisitionRequests;
    const draftReference = await produceReference(firstBinding, apiAddress, webhookSecret, {
      draft: true,
    });
    assert.deepEqual(await consumer.pollOnce(stop.signal), { kind: 'draft_skipped' });
    assert.equal(acquisitionRequests, readsBeforeDraft);
    assert.equal(await store.find(draftReference.id), undefined);
    assert.deepEqual(await reviewCounts(), {
      deliveries: 1,
      outbox: 1,
      runs: 0,
      handoffs: 0,
      evidence: 0,
    });
    const openedDelivery = { deliveryId: randomUUID(), action: 'opened' };
    firstReference = await produceReference(
      firstBinding,
      apiAddress,
      webhookSecret,
      openedDelivery,
    );
    first = await consumer.pollOnce(stop.signal);
    assert.equal(first.kind, 'handed_off');
    assert.equal(first.replayed, false);
    assert.equal((await store.find(firstReference.id)).state, 'started');
    const expectedIdentity = {
      tenantId: firstBinding.tenantId,
      repository: `${firstBinding.owner}/${firstBinding.repo}`,
      pullRequestNumber: 7,
      runId: first.runId,
      headSha,
    };
    const firstEvidence = await completed(client, first, firstBinding.tenantId, expectedIdentity);
    assert.ok(acquisitionRequests >= 8);
    const oneReview = { deliveries: 2, outbox: 2, runs: 1, handoffs: 1, evidence: 1 };
    assert.deepEqual(await reviewCounts(), oneReview);
    phase = 'replay';
    const readsBeforeHttpReplay = acquisitionRequests;
    const httpReplay = await produceReference(
      firstBinding,
      apiAddress,
      webhookSecret,
      openedDelivery,
    );
    assert.deepEqual(httpReplay, firstReference);
    assert.deepEqual(await reviewCounts(), oneReview);
    assert.equal(acquisitionRequests, readsBeforeHttpReplay);
    const afterHttpReplay = await localQueue.queue.receive(
      { maxMessages: 1, waitSeconds: 0, visibilitySeconds: 1 },
      stop.signal,
    );
    assert.deepEqual(afterHttpReplay, { deliveries: [], rejected: [] });
    const readsBeforeReplay = acquisitionRequests;
    await localQueue.queue.send(firstReference, stop.signal);
    const replay = await consumer.pollOnce(stop.signal);
    assert.equal(replay.kind, 'handed_off');
    assert.equal(replay.temporalRunId, first.temporalRunId);
    assert.equal(replay.replayed, true);
    assert.equal(acquisitionRequests, readsBeforeReplay);
    assert.equal(
      (await completed(client, replay, firstBinding.tenantId, expectedIdentity)).evidence_digest,
      firstEvidence.evidence_digest,
    );
    assert.equal(replay.runId, first.runId);
    assert.equal(replay.workflowId, first.workflowId);
    assert.deepEqual(await reviewCounts(), oneReview);
    await localQueue.queue.send(firstReference, stop.signal);
    phase = 'command-replay';
    const commandReplay = executable(
      '../../dist/run-queue-orchestrator.js',
      ['once'],
      referenceEnvironment,
      { mayComplete: true },
    );
    const cliResult = await completedChild(commandReplay);
    assert.equal(cliResult.kind, 'handed_off');
    assert.equal(cliResult.runId, first.runId);
    assert.equal(cliResult.temporalRunId, first.temporalRunId);
    assert.equal(cliResult.replayed, true);
    // Prove the real reference process observes the pinned service result using
    // its restricted role, independently of review execution and command replay.
    const until = Date.now() + 15_000;
    let observed;
    while (!observed && Date.now() < until) {
      check();
      observed = (
        await fixture.postgres.admin.query(
          `SELECT temporal_run_id, transport_status FROM ${fixture.table('review_transport_outcomes')}
         WHERE tenant_id=$1 AND review_run_id=$2`,
          [firstBinding.tenantId, first.runId],
        )
      ).rows[0];
      if (!observed) await delay(250, undefined, { signal: stop.signal });
    }
    assert.deepEqual(observed, {
      temporal_run_id: first.temporalRunId,
      transport_status: 'completed',
    });
    assert.equal(
      acquisitionRequests,
      readsBeforeReplay,
      'The actual replay command must not need external GitHub acquisition',
    );
  }
  const crashConfiguration = {
    databaseUrl,
    metadataUrl,
    schema: fixture.schema,
    tenantId: firstBinding.tenantId,
    queue: {
      endpoint: endpoint.origin,
      queueUrl,
      region: 'us-east-1',
      timeoutMs: 10000,
      maxAttempts: 1,
    },
    address,
    topology,
    githubOrigin: origin,
    appEnvironment,
  };
  phase = mode === 'lease-retry' ? 'lease-retry' : 'recovery';
  if (mode === 'lease-retry') {
    const binding = await fixture.seedBinding({ tenantId: firstBinding.tenantId });
    const reference = await produceReference(binding, apiAddress, webhookSecret);
    const checkpoint = await crashAtCheckpoint(crashConfiguration, 'before-request');
    // Only the crash checkpoint proves that SQS has leased the message. Process
    // startup time must not shorten the visibility wait on a busy runner.
    const startedAt = performance.now();
    assert.equal(checkpoint.referenceId, reference.id);
    const handoff = await store.find(reference.id);
    assert.equal(handoff.state, 'starting');
    await assert.rejects(
      connection.withDeadline(Date.now() + 5000, () =>
        client.workflow.getHandle(handoff.workflowId).describe(),
      ),
      (error) => error?.name === 'WorkflowNotFoundError',
    );
    // The wrapper starts the independently owned roundtrip only after the real
    // lease and crash checkpoint exist. Both fixtures retain their own queues.
    if (!process.connected || !process.send) throw new Error('Missing owned parent');
    process.send({ queueLeaseReady: true }, () => {});
    // Keep the real queue's normal lease. No artificial clock or visibility
    // shortening can turn this into the fake-port 120-second regression.
    await delay(Math.max(0, 121_000 - (performance.now() - startedAt)), undefined, {
      signal: stop.signal,
    });
    const retried = await consumer.pollOnce(stop.signal);
    assert.equal(retried.kind, 'handed_off');
    assert.equal(retried.runId, checkpoint.runId);
    assert.ok(performance.now() - startedAt >= 120_000);
    await completed(client, retried, firstBinding.tenantId);
  } else {
    const additional = await Promise.all([
      produceReference(firstBinding, apiAddress, webhookSecret),
      produceReference(firstBinding, apiAddress, webhookSecret),
    ]);
    assert.notEqual(additional[0].id, additional[1].id);
    const secondConsumer = createQueueOrchestrator({
      tenantId: firstBinding.tenantId,
      topology,
      queue: localQueue.queue,
      store,
      admission,
      temporal,
    });
    const converged = await Promise.all([
      consumer.pollOnce(stop.signal),
      secondConsumer.pollOnce(stop.signal),
    ]);
    for (const result of converged) {
      assert.equal(result.kind, 'handed_off');
      assert.equal(result.runId, first.runId);
      assert.equal(result.temporalRunId, first.temporalRunId);
    }
    const deferredBinding = await fixture.seedBinding({ tenantId: firstBinding.tenantId });
    const deferredReference = await seedReference(deferredBinding, false);
    await localQueue.queue.send(deferredReference, stop.signal);
    assert.deepEqual(await consumer.pollOnce(stop.signal), {
      kind: 'deferred',
      reason: 'ingress_confirmation_pending',
    });
    await fixture.postgres.admin.query(
      `UPDATE ${fixture.table('webhook_outbox')} SET state='queued',queued_at=now() WHERE id=$1`,
      [deferredReference.id],
    );
    await delay(5100, undefined, { signal: stop.signal });
    const confirmed = await consumer.pollOnce(stop.signal);
    assert.equal(confirmed.kind, 'handed_off');
    await completed(client, confirmed, firstBinding.tenantId);
    const secondBinding = await fixture.seedBinding({ tenantId: firstBinding.tenantId });
    const secondReference = await seedReference(secondBinding);
    let acceptedButLost = 0;
    const uncertain = createTemporalHandoffClient({
      ...sdkPort,
      async start(request, scope) {
        await sdkPort.start(request, scope);
        acceptedButLost++;
        throw new Error('Synthetic lost accepted start response');
      },
      close: async () => {},
    });
    handoffClients.push(uncertain);
    const recover = createQueueOrchestrator({
      tenantId: firstBinding.tenantId,
      topology,
      queue: localQueue.queue,
      store,
      admission,
      temporal: uncertain,
    });
    await localQueue.queue.send(secondReference, stop.signal);
    const recovered = await recover.pollOnce(stop.signal);
    assert.equal(recovered.kind, 'handed_off');
    assert.equal(acceptedButLost, 1);
    await completed(client, recovered, firstBinding.tenantId);
    const crashBinding = await fixture.seedBinding({ tenantId: firstBinding.tenantId });
    const crashReference = await produceReference(crashBinding, apiAddress, webhookSecret);
    const accepted = await crashAtCheckpoint(crashConfiguration, 'after-acceptance');
    assert.equal(accepted.referenceId, crashReference.id);
    assert.equal((await store.find(crashReference.id)).state, 'starting');
    await localQueue.queue.send(crashReference, stop.signal);
    const adopted = await consumer.pollOnce(stop.signal);
    assert.equal(adopted.kind, 'handed_off');
    assert.equal(adopted.runId, accepted.runId);
    assert.equal(adopted.temporalRunId, accepted.temporalRunId);
    await completed(client, adopted, firstBinding.tenantId);
    const cancelBinding = await fixture.seedBinding({ tenantId: firstBinding.tenantId });
    const cancelReference = await produceReference(cancelBinding, apiAddress, webhookSecret);
    const authority = await store.resolve(cancelReference.id);
    assert.equal(authority.kind, 'ready');
    const cancelledAdmission = await admission.admit(
      {
        app: 'review',
        repositoryId: cancelBinding.repositoryId,
        pullNumber: 7,
        expectedHeadSha: headSha,
      },
      stop.signal,
    );
    const preparedCancellation = await store.prepare(
      authority.delivery,
      cancelledAdmission,
      topology,
      stop.signal,
    );
    const cancelCommand = executable(
      '../../dist/run-queue-orchestrator.js',
      ['cancel-before-start', cancelReference.id],
      referenceEnvironment,
      { mayComplete: true },
    );
    phase = 'cancel-command';
    const cancellation = await completedChild(cancelCommand);
    phase = 'recovery';
    assert.equal(cancellation.kind, 'cancelled_before_start');
    assert.equal(cancellation.runId, preparedCancellation.runId);
    const cancelled = await consumer.pollOnce(stop.signal);
    assert.equal(cancelled.kind, 'cancelled_before_start');
    assert.equal(cancelled.runId, preparedCancellation.runId);
    const empty = await localQueue.queue.receive(
      { maxMessages: 1, waitSeconds: 0, visibilitySeconds: 1 },
      stop.signal,
    );
    assert.deepEqual(empty, { deliveries: [], rejected: [] });
    const blockedBinding = await fixture.seedBinding({ tenantId: firstBinding.tenantId });
    const blockedReference = await seedReference(blockedBinding);
    await fixture.postgres.admin.query(
      `UPDATE ${fixture.table('installations')} SET suspended_at=now() WHERE id=$1`,
      [blockedBinding.installationId],
    );
    const beforeBlocked = acquisitionRequests;
    await localQueue.queue.send(blockedReference, stop.signal);
    const blocked = await consumer.pollOnce(stop.signal);
    assert.deepEqual(blocked, { kind: 'unavailable', reason: 'unsupported_work' });
    assert.equal(acquisitionRequests, beforeBlocked);
    assert.equal(
      (
        await fixture.postgres.admin.query(
          `SELECT count(*)::int AS n FROM ${fixture.table('review_workflow_handoffs')} WHERE tenant_id=$1`,
          [firstBinding.tenantId],
        )
      ).rows[0].n,
      5,
    );
    assert.equal(
      (
        await fixture.postgres.admin.query(
          `SELECT count(*)::int AS n FROM ${fixture.table('review_execution_evidence')} WHERE tenant_id=$1`,
          [firstBinding.tenantId],
        )
      ).rows[0].n,
      4,
    );
  }
  if (mode === 'roundtrip') {
    phase = 'recovery';
    await stopChild(workerProcess, [143]);
    workerProcess = undefined;
    await qualifyTransportFaults({
      fixture,
      tenantId: firstBinding.tenantId,
      topology,
      client,
      connection,
      temporal,
      environment: referenceEnvironment,
      signal: stop.signal,
      convertToDraft: async (binding) => {
        draftRepositories.add(binding.githubRepositoryId);
        await produceReference(binding, apiAddress, webhookSecret, {
          action: 'converted_to_draft',
          draft: true,
        });
        assert.deepEqual(await consumer.pollOnce(stop.signal), {
          kind: 'draft_conversion_handled',
        });
      },
      startWorker: async () => {
        workerProcess = executable('../../dist/run-reference-worker.js', [], referenceEnvironment);
        await waitForPollers();
      },
    });
    // The earlier successful workflow also survives a process restart.
    assert.equal((await store.find(firstReference.id)).temporalRunId, first.temporalRunId);
    await completed(client, first, firstBinding.tenantId);
  }
  assert.equal(protocolFailure, undefined);
  check();
} catch (error) {
  report('operation', 'failure');
  operationFailure = error;
} finally {
  if (operationFailure) report('operation', 'failure');
  try {
    stop.abort();
    await stopChild(workerProcess, [143]);
    await stopChild(apiProcess, [0]);
    for (const record of [...consumerChildren]) await stopChild(record, [0, 143]);
    const cleanup = [];
    // Close each operation lifetime and the separately owned shared connection
    // exactly once, after the native workers have stopped.
    for (const handoff of handoffClients) cleanup.push(handoff.close());
    if (queueAdmin && queueUrl)
      cleanup.push(
        queueAdmin.send(new DeleteQueueCommand({ QueueUrl: queueUrl }), {
          abortSignal: globalThis.AbortSignal.timeout(5000),
        }),
      );
    if (server) {
      server.closeIdleConnections();
      server.closeAllConnections();
      cleanup.push(
        new Promise((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        ),
      );
    }
    if (fixture) cleanup.push(fixture.close());
    if (connection) cleanup.push(connection.close());
    for (const socket of bridgeSockets) socket.destroy();
    if (bridge)
      cleanup.push(
        new Promise((resolve, reject) =>
          bridge.close((error) => (error ? reject(error) : resolve())),
        ),
      );
    const outcomes = await Promise.allSettled(cleanup);
    if (outcomes.some((result) => result.status === 'rejected')) failedCleanup();
    localQueue?.close();
    queueAdmin?.destroy();
    if (temporalLifecycle && !cleanOwnedProcessExit(await temporalLifecycle.close()))
      failedCleanup();
    await temporalLog?.close();
    await rm(root, { recursive: true, force: true });
    process.removeListener('SIGINT', interrupted);
    process.removeListener('SIGTERM', interrupted);
    process.removeListener('disconnect', interrupted);
  } catch (error) {
    failedCleanup();
    cleanupException = error;
    cleanupExceptionCaught = true;
  }
}
if (cleanupExceptionCaught) throw cleanupException;
if (operationFailure || cleanupFailure) {
  process.stderr.write('Owned queue Temporal integration failed\n');
  process.exitCode = 1;
} else process.stdout.write('owned queue Temporal integration passed\n');
if (process.connected) process.disconnect();
