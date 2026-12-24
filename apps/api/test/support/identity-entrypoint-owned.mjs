import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { Agent, createServer as httpServer, request } from 'node:http';
import { connect, createServer as netServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { fileURLToPath, URL, URLSearchParams } from 'node:url';
import { startIdentitySessionFixture } from '../../../../packages/db/test/support/identity-session-fixture.ts';

const apiRoot = fileURLToPath(new URL('../../', import.meta.url));
const preload = fileURLToPath(new URL('./identity-entrypoint-forward.mjs', import.meta.url));
const origin = 'https://identity.example.test';
const clientId = 'Iv1.compiled-identity-fixture';
const clientSecret = 'SYNTHETIC_ENTRYPOINT_PRIVATE_CLIENT_SECRET';
const accessToken = `ghu_123_${'a'.repeat(180)}.${'b'.repeat(180)}.${'c'.repeat(150)}`;
const privateKey = Buffer.alloc(32, 73).toString('base64');
const agent = new Agent({ keepAlive: true, maxSockets: 4 });
const proxySockets = new Set();
const captured = { stdout: '', stderr: '' };
let fixture;
let root;
let proxy;
let provider;
let child;
let childExit;
let childResult;
let childExited = false;
let outputExceeded = false;
let interrupted = false;
let interruptionTimer;
let protocolFailed = false;
let exchangeCount = 0;
let userCount = 0;
let repositoryCount = 0;
let challenge;
let apiPort;
let state;
let browserState;
let session;
let stage = 'setup';
let succeeded = false;

const interrupt = () => {
  interrupted = true;
  process.exitCode = 1;
  agent.destroy();
  if (child && !childExited) child.kill('SIGTERM');
  interruptionTimer ??= setTimeout(() => {
    if (child && !childExited) child.kill('SIGKILL');
    process.exit(1);
  }, 10_000);
  interruptionTimer.unref();
};
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);
const requireActive = () => {
  if (interrupted) throw new Error('Owned fixture interrupted');
};

async function bounded(promise, milliseconds = 10_000) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Owned fixture deadline')), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function body(message, limit = 32_768) {
  const chunks = [];
  let length = 0;
  for await (const chunk of message) {
    length += chunk.length;
    assert.ok(length <= limit);
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function json(response, value) {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify(value));
}

function call(method, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const outgoing = request(
      { host: '127.0.0.1', port: apiPort, method, path, headers, agent },
      (incoming) => {
        body(incoming).then(
          (text) => resolve({ status: incoming.statusCode, headers: incoming.headers, body: text }),
          reject,
        );
      },
    );
    outgoing.setTimeout(10_000, () => outgoing.destroy(new Error('Owned HTTP deadline')));
    outgoing.once('error', reject);
    outgoing.end();
  });
}

function cookie(headers, suffix) {
  const value = (headers['set-cookie'] ?? []).find((item) =>
    item.startsWith(`__Host-ctr_review_${suffix}=`),
  );
  assert.ok(value);
  assert.match(value, /; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=[1-9][0-9]*/);
  return value.split(';')[0];
}

async function hashes(directory, prefix = '') {
  const result = [];
  for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    assert.equal(entry.isSymbolicLink(), false);
    if (entry.isDirectory()) result.push(...(await hashes(join(directory, entry.name), relative)));
    else {
      assert.equal(entry.isFile(), true);
      result.push([
        relative,
        createHash('sha256')
          .update(await readFile(join(directory, entry.name)))
          .digest('hex'),
      ]);
    }
  }
  return result;
}

async function stopChild() {
  if (!child || childResult) return;
  if (!childExited) child.kill('SIGTERM');
  try {
    childResult = await bounded(childExit);
  } catch {
    child.kill('SIGKILL');
    childResult = await bounded(childExit);
    throw new Error('Owned identity process did not stop gracefully');
  }
}

async function closeServer(server, sockets) {
  if (!server) return;
  const closing = server.listening
    ? new Promise((resolve) => server.close(resolve))
    : Promise.resolve();
  if (sockets) for (const socket of sockets) socket.destroy();
  server.closeAllConnections?.();
  await bounded(closing);
}

try {
  fixture = await startIdentitySessionFixture();
  requireActive();
  const own = await fixture.seedReview();
  const foreign = await fixture.seedReview(fixture.tenantB, fixture.repositoryB);
  root = await mkdtemp(join(tmpdir(), 'ctr-identity-entrypoint-'));
  const artifactApi = join(root, 'apps/api');
  await mkdir(artifactApi, { recursive: true, mode: 0o700 });
  await cp(join(apiRoot, 'dist'), join(artifactApi, 'dist'), { recursive: true });
  await cp(join(apiRoot, 'package.json'), join(artifactApi, 'package.json'));
  assert.deepEqual(await hashes(join(artifactApi, 'dist')), await hashes(join(apiRoot, 'dist')));
  assert.deepEqual(
    await readFile(join(artifactApi, 'package.json')),
    await readFile(join(apiRoot, 'package.json')),
  );
  await symlink(join(apiRoot, 'node_modules'), join(artifactApi, 'node_modules'), 'dir');
  // No .env is copied into this private artifact root. The child reads the real
  // built entry point and actual existing package dependencies, not source ports.
  assert.equal(dirname(dirname(dirname(join(artifactApi, 'dist')))), root);
  await assert.rejects(readFile(join(root, '.env')), { code: 'ENOENT' });

  const actualPg = new URL(fixture.sessionOptions.connectionString);
  const socketDirectory = actualPg.searchParams.get('host');
  const socketPort = actualPg.searchParams.get('port');
  assert.ok(socketDirectory?.startsWith('/'));
  assert.match(socketPort ?? '', /^[1-9][0-9]{0,4}$/);
  const socketPath = join(socketDirectory, `.s.PGSQL.${socketPort}`);
  proxy = netServer((incoming) => {
    if (proxySockets.size >= 24) return incoming.destroy();
    const upstream = connect({ path: socketPath });
    for (const connection of [incoming, upstream]) {
      proxySockets.add(connection);
      connection.setTimeout(15_000, () => connection.destroy());
      connection.once('close', () => proxySockets.delete(connection));
      connection.on('error', () => {
        incoming.destroy();
        upstream.destroy();
      });
    }
    incoming.pipe(upstream);
    upstream.pipe(incoming);
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const tcpUrl = (original) => {
    const value = new URL(original);
    value.hostname = '127.0.0.1';
    value.port = String(proxy.address().port);
    value.search = '';
    return value.href;
  };

  provider = httpServer((incoming, response) => {
    void (async () => {
      if (incoming.url === '/login/oauth/access_token') {
        assert.equal(incoming.method, 'POST');
        const form = new URLSearchParams(await body(incoming, 16_384));
        assert.equal(form.get('client_id'), clientId);
        assert.equal(form.get('client_secret'), clientSecret);
        assert.equal(form.get('redirect_uri'), `${origin}/auth/github/callback`);
        assert.equal(form.get('code'), 'compiled-entrypoint-code');
        assert.equal(
          createHash('sha256').update(form.get('code_verifier')).digest('base64url'),
          challenge,
        );
        exchangeCount++;
        return json(response, {
          access_token: accessToken,
          token_type: 'bearer',
          expires_in: 28_800,
          scope: '',
        });
      }
      assert.equal(incoming.method, 'GET');
      assert.equal(incoming.headers.authorization, `Bearer ${accessToken}`);
      if (incoming.url === '/user') {
        userCount++;
        return json(response, { id: 1001, login: 'alice' });
      }
      if (incoming.url === '/user/installations?per_page=100&page=1')
        return json(response, {
          total_count: 1,
          installations: [{ id: 101, app_id: 8001, suspended_at: null }],
        });
      if (incoming.url === '/user/installations/101/repositories?per_page=100&page=1')
        return json(response, {
          total_count: 1,
          repositories: [{ id: 101, full_name: 'tenant-a/repo-a', permissions: { pull: true } }],
        });
      assert.equal(incoming.url, '/repos/tenant-a/repo-a');
      repositoryCount++;
      json(response, { id: 101, full_name: 'tenant-a/repo-a', permissions: { pull: true } });
    })().catch(() => {
      protocolFailed = true;
      response.destroy();
    });
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const providerOrigin = `http://127.0.0.1:${provider.address().port}`;
  const bundle = join(root, 'private-identity.json');
  await writeFile(
    bundle,
    JSON.stringify({
      publicOrigin: origin,
      github: { clientId, clientSecret, appId: '8001', namespace: 'review' },
      sessionKeys: { activeKeyId: 'owned-entrypoint', keys: { 'owned-entrypoint': privateKey } },
      database: {
        identityUrl: tcpUrl(fixture.sessionOptions.connectionString),
        tenantAuditUrl: tcpUrl(fixture.auditOptions.tenantConnectionString),
        securityAuditUrl: tcpUrl(fixture.auditOptions.securityConnectionString),
        schema: fixture.schema,
      },
    }),
    { mode: 0o600 },
  );
  const reservation = netServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  apiPort = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));
  stage = 'compiled-server-start';
  requireActive();
  child = fork(join(artifactApi, 'dist/serve-identity.js'), ['--configuration', bundle], {
    execPath: process.execPath,
    execArgv: ['--import', preload],
    cwd: root,
    env: {
      NODE_ENV: 'test',
      HOST: '127.0.0.1',
      PORT: String(apiPort),
      LOG_LEVEL: 'info',
      CTR_IDENTITY_TEST_PROVIDER_ORIGIN: providerOrigin,
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  childExit = new Promise((resolve, reject) => {
    child.once('error', () => reject(new Error('Owned identity process launch failed')));
    child.once('exit', () => {
      childExited = true;
    });
    // Close observes both process exit and drained stdout/stderr pipes, so the
    // privacy assertions cannot miss a final chunk emitted immediately at exit.
    child.once('close', (code, signal) => {
      childResult = { code, signal };
      resolve(childResult);
    });
  });
  void childExit.catch(() => {});
  for (const kind of ['stdout', 'stderr'])
    child[kind].on('data', (chunk) => {
      if (Buffer.byteLength(captured[kind]) + chunk.length > 131_072) {
        outputExceeded = true;
        child.kill('SIGTERM');
        return;
      }
      captured[kind] += chunk.toString('utf8');
    });
  await bounded(
    (async () => {
      for (;;) {
        requireActive();
        if (childResult) throw new Error('Owned identity process exited before readiness');
        const health = await call('GET', '/healthz').catch(() => null);
        if (health?.status === 200 && JSON.parse(health.body).service === 'completetech-review-api')
          return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    })(),
  );

  stage = 'real-oauth-and-audited-read';
  requireActive();
  const login = await call('POST', `/tenants/${fixture.tenantA}/auth/login`, { origin });
  assert.equal(login.status, 302);
  const authorize = new URL(login.headers.location);
  assert.equal(authorize.origin + authorize.pathname, 'https://github.com/login/oauth/authorize');
  assert.equal(authorize.searchParams.get('client_id'), clientId);
  assert.equal(authorize.searchParams.get('redirect_uri'), `${origin}/auth/github/callback`);
  assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(authorize.searchParams.has('scope'), false);
  challenge = authorize.searchParams.get('code_challenge');
  state = authorize.searchParams.get('state');
  browserState = cookie(login.headers, 'oauth');
  const callback = await call(
    'GET',
    `/auth/github/callback?code=compiled-entrypoint-code&state=${state}`,
    { cookie: browserState },
  );
  assert.equal(callback.status, 302);
  session = cookie(callback.headers, 'session');
  const view = await call(
    'GET',
    `/tenants/${fixture.tenantA}/repositories/${fixture.repositoryA}/reviews`,
    { cookie: session },
  );
  assert.equal(view.status, 200);
  assert.deepEqual(
    JSON.parse(view.body).reviews.map((item) => item.id),
    [own.runId],
  );
  assert.equal(view.body.includes(foreign.runId), false);
  const denied = await call(
    'GET',
    `/tenants/${fixture.tenantB}/repositories/${fixture.repositoryB}/reviews`,
    { cookie: session, 'x-tenant-id': fixture.tenantB, 'x-role': 'owner' },
  );
  assert.equal(denied.status, 403);
  const audit = await fixture.admin.query(
    `SELECT count(*)::int AS count FROM "${fixture.schema}".audit_events WHERE tenant_id=$1 AND action='authorization.review_read.allow' AND details->>'outcome'='allow'`,
    [fixture.tenantA],
  );
  assert.equal(audit.rows[0].count, 1);
  const stored = await fixture.admin.query(
    `SELECT encrypted_token FROM "${fixture.schema}".identity_sessions WHERE tenant_id=$1`,
    [fixture.tenantA],
  );
  assert.equal(stored.rows.length, 1);
  assert.equal(JSON.stringify(stored.rows).includes(accessToken), false);
  assert.equal(exchangeCount, 1);
  assert.ok(userCount >= 2);
  assert.equal(repositoryCount, 1);
  assert.equal(protocolFailed, false);

  stage = 'owned-sigterm-and-private-output';
  requireActive();
  agent.destroy();
  await stopChild();
  assert.deepEqual(childResult, { code: 0, signal: null });
  assert.equal(outputExceeded, false);
  assert.equal(captured.stderr, '');
  const recorded = captured.stdout + captured.stderr;
  for (const secret of [
    clientSecret,
    accessToken,
    privateKey,
    state,
    browserState,
    session,
    'compiled-entrypoint-code',
  ])
    assert.equal(recorded.includes(secret), false);
  succeeded = true;
} catch {
  process.stderr.write(`Identity entrypoint integration failed at ${stage}\n`);
  process.exitCode = 1;
} finally {
  agent.destroy();
  const cleanup = [
    () => stopChild(),
    () => closeServer(provider),
    () => closeServer(proxy, proxySockets),
    () => fixture?.close(),
    () => root && rm(root, { recursive: true, force: true }),
  ];
  for (const close of cleanup)
    try {
      await close();
    } catch {
      process.stderr.write('Identity entrypoint cleanup failed\n');
      process.exitCode = 1;
    }
  process.removeListener('SIGINT', interrupt);
  process.removeListener('SIGTERM', interrupt);
  clearTimeout(interruptionTimer);
}
if (succeeded && !process.exitCode)
  process.stdout.write(
    'identity entrypoint: compiled server, sessions, audited read and shutdown verified\n',
  );
