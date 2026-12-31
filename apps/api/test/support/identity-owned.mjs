import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { Agent, createServer, request } from 'node:http';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { URL, URLSearchParams } from 'node:url';
import { parseConfig } from '@ctr/config';
import { buildApp } from '../../src/app.ts';
import { createGitHubUserClient } from '../../src/github-user-client.ts';
import { createIdentityCipher } from '../../src/identity-crypto.ts';
import { createIdentityService } from '../../src/identity-service.ts';
import { startIdentitySessionFixture } from '../../../../packages/db/test/support/identity-session-fixture.ts';

const origin = 'https://identity.example.test';
const clientId = 'Iv1.owned-identity-fixture';
const clientSecret = 'SYNTHETIC_PRIVATE_CLIENT_SECRET';
const accessToken = `ghu_123_${'a'.repeat(180)}.${'b'.repeat(180)}.${'c'.repeat(150)}`;
const cipher = createIdentityCipher({
  activeKeyId: 'owned-fixture',
  keys: { 'owned-fixture': Buffer.alloc(32, 72).toString('base64') },
});
const agent = new Agent({ keepAlive: true, maxSockets: 4 });
const logs = [];
let fixture;
let app;
let provider;
let service;
let stage = 'setup';
let providerFailure;
let remoteRead = true;
let listingAvailable = true;
let remoteUser = true;
let exchangeCount = 0;
let readCount = 0;
let lastReadAuditCount = 0;
let heldResponse;
let markHeld;
let markProviderClosed;
let cancelledExchange;
let providerClosed;
const challenges = new Map();

function send(response, value, status = 200) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(value));
}

async function boundedBody(message) {
  const chunks = [];
  let size = 0;
  for await (const chunk of message) {
    size += chunk.length;
    assert.ok(size <= 16_384);
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function cookie(headers, suffix) {
  const items = headers['set-cookie'] ?? [];
  const item = items.find(
    (value) => value.startsWith(`__Host-ctr_review_${suffix}=`) && !value.includes('Max-Age=0'),
  );
  assert.ok(item);
  assert.match(item, /; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=[1-9][0-9]*/);
  return item.split(';')[0];
}

function call(method, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const address = app.server.address();
    const incoming = request(
      { host: '127.0.0.1', port: address.port, method, path, agent, headers },
      (response) => {
        boundedBody(response).then(
          (body) => resolve({ status: response.statusCode, headers: response.headers, body }),
          reject,
        );
      },
    );
    incoming.setTimeout(12_000, () => incoming.destroy(new Error('Owned HTTP deadline')));
    incoming.once('error', reject);
    incoming.end();
  });
}

async function deadline(promise) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Owned fixture deadline')), 10_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function sessionCount() {
  const result = await fixture.admin.query(
    `SELECT count(*)::int AS total FROM "${fixture.schema}".identity_sessions`,
  );
  return result.rows[0].total;
}

async function begin(tenantId = fixture.tenantA, code = 'owned-code', dashboard = false) {
  const start = await call(
    'POST',
    `/tenants/${tenantId}/auth/login${dashboard ? '?destination=dashboard' : ''}`,
    { origin, ...(dashboard ? { 'content-type': 'text/plain' } : {}) },
  );
  assert.equal(start.status, 302);
  const authorize = new URL(start.headers.location);
  assert.equal(authorize.origin + authorize.pathname, 'https://github.com/login/oauth/authorize');
  assert.equal(authorize.searchParams.get('client_id'), clientId);
  assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(authorize.searchParams.get('redirect_uri'), `${origin}/auth/github/callback`);
  assert.equal(authorize.searchParams.has('scope'), false);
  challenges.set(code, authorize.searchParams.get('code_challenge'));
  return {
    cookie: cookie(start.headers, 'oauth'),
    path: `/auth/github/callback?code=${code}&state=${authorize.searchParams.get('state')}`,
  };
}

async function login(code, previous) {
  const pending = await begin(fixture.tenantA, code);
  const callback = await call('GET', pending.path, {
    cookie: [pending.cookie, previous].filter(Boolean).join('; '),
  });
  assert.equal(callback.status, 302);
  assert.equal(callback.headers.location, `/tenants/${fixture.tenantA}/auth/session`);
  assert.equal(callback.headers['cache-control'], 'no-store');
  return { ...pending, session: cookie(callback.headers, 'session') };
}

try {
  fixture = await startIdentitySessionFixture();
  const seeded = await fixture.seedReview();
  const sameHeadSecondPr = await fixture.seedReview(
    fixture.tenantA,
    fixture.repositoryA,
    seeded.headSha,
    2,
  );
  await fixture.admin.query(
    `UPDATE "${fixture.schema}".review_runs SET created_at=statement_timestamp() WHERE id=$1`,
    [sameHeadSecondPr.runId],
  );
  await fixture.admin.query(
    `UPDATE "${fixture.schema}".review_runs SET created_at=statement_timestamp()-interval '1 minute' WHERE id=$1`,
    [seeded.runId],
  );
  const foreign = await fixture.seedReview(fixture.tenantB, fixture.repositoryB);
  await fixture.admin.query(
    `GRANT SELECT (id,tenant_id,repository_id,github_pr_number) ON "${fixture.schema}".pull_requests TO identity_service`,
  );
  await fixture.admin.query(
    `GRANT SELECT (tenant_id,review_run_id,head_sha,snapshot_id,decision,floor_depth) ON "${fixture.schema}".review_run_routing TO identity_service`,
  );
  const actualStore = fixture.store({ includePullRequestNumber: true, includeRouting: true });
  const audit = fixture.audit();
  // Observe the committed allow record immediately before the real data-store call.
  // Every store operation remains the actual checked PostgreSQL implementation.
  const observedStore = {
    ...actualStore,
    async reviews(input, signal) {
      const decisions = await fixture.admin.query(
        `SELECT count(*)::int AS total FROM "${fixture.schema}".audit_events WHERE tenant_id=$1 AND action='authorization.review_read.allow' AND details->>'outcome'='allow'`,
        [fixture.tenantA],
      );
      assert.ok(decisions.rows[0].total > lastReadAuditCount);
      lastReadAuditCount = decisions.rows[0].total;
      readCount++;
      return actualStore.reviews(input, signal);
    },
  };
  provider = createServer((incoming, response) => {
    void (async () => {
      if (incoming.url === '/login/oauth/access_token') {
        assert.equal(incoming.method, 'POST');
        const form = new URLSearchParams(await boundedBody(incoming));
        assert.equal(form.get('client_id'), clientId);
        assert.equal(form.get('client_secret'), clientSecret);
        assert.equal(form.get('redirect_uri'), `${origin}/auth/github/callback`);
        const code = form.get('code');
        assert.ok(challenges.has(code));
        assert.equal(
          createHash('sha256').update(form.get('code_verifier')).digest('base64url'),
          challenges.get(code),
        );
        exchangeCount++;
        if (code === 'cancel-code') {
          heldResponse = response;
          response.once('close', () => markProviderClosed());
          markHeld();
          return;
        }
        return send(response, {
          access_token: accessToken,
          token_type: 'bearer',
          expires_in: 28_800,
          scope: '',
        });
      }
      assert.equal(incoming.headers.authorization, `Bearer ${accessToken}`);
      if (incoming.url === '/user')
        return send(
          response,
          remoteUser ? { id: 1001, login: 'alice' } : {},
          remoteUser ? 200 : 401,
        );
      if (incoming.url === '/user/installations?per_page=100&page=1') {
        if (!listingAvailable) return send(response, {}, 503);
        return send(response, {
          total_count: 2,
          installations: [
            { id: 101, app_id: 8001, suspended_at: null },
            { id: 202, app_id: 8001, suspended_at: null },
          ],
        });
      }
      if (incoming.url === '/user/installations/101/repositories?per_page=100&page=1')
        return send(response, {
          total_count: 2,
          repositories: [
            { id: 101, full_name: 'tenant-a/repo-a', permissions: { pull: remoteRead } },
            { id: 303, full_name: 'tenant-a/unbound', permissions: { pull: true } },
          ],
        });
      assert.equal(incoming.url, '/repos/tenant-a/repo-a');
      send(response, { id: 101, full_name: 'tenant-a/repo-a', permissions: { pull: remoteRead } });
    })().catch(() => {
      providerFailure = new Error('Owned GitHub protocol assertion failed');
      response.destroy();
    });
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const providerOrigin = `http://127.0.0.1:${provider.address().port}`;
  const client = createGitHubUserClient({
    clientId,
    clientSecret,
    redirectUri: `${origin}/auth/github/callback`,
    fetch: (input, options) => {
      const fixed = new URL(String(input));
      assert.ok(['https://github.com', 'https://api.github.com'].includes(fixed.origin));
      assert.equal(options.redirect, 'manual');
      return globalThis.fetch(`${providerOrigin}${fixed.pathname}${fixed.search}`, options);
    },
  });
  service = createIdentityService({
    publicOrigin: origin,
    clientId,
    appNamespace: 'review',
    githubAppId: '8001',
    cipher,
    client,
    store: observedStore,
    audit,
  });
  app = buildApp({
    config: parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'info' }),
    authorization: service.authorization,
    logStream: { write: (line) => logs.push(line) },
  });
  service.register(app);
  await app.listen({ host: '127.0.0.1', port: 0 });
  const reviewPath = `/tenants/${fixture.tenantA}/repositories/${fixture.repositoryA}/reviews`;

  stage = 'login-and-durable-read';
  const browser = await begin(fixture.tenantA, 'browser-form-code', true);
  const browserCallback = await call('GET', browser.path, { cookie: browser.cookie });
  assert.equal(browserCallback.status, 302);
  assert.equal(browserCallback.headers.location, `/dashboard/${fixture.tenantA}`);
  assert.equal(browserCallback.headers['cache-control'], 'no-store');
  const browserSession = cookie(browserCallback.headers, 'session');
  assert.equal((await call('GET', browser.path, { cookie: browser.cookie })).status, 400);
  const signed = await login('first-code', browserSession);
  const encrypted = await fixture.admin.query(
    `SELECT encrypted_token FROM "${fixture.schema}".identity_sessions`,
  );
  assert.equal(encrypted.rows.length, 1);
  assert.notEqual(encrypted.rows[0].encrypted_token, accessToken);
  assert.equal(JSON.stringify(encrypted.rows).includes(accessToken), false);
  const listPath = `/tenants/${fixture.tenantA}/auth/repositories`;
  const listHeaders = { cookie: signed.session };
  const listed = await call('GET', listPath, listHeaders);
  assert.equal(listed.status, 200);
  assert.equal(listed.headers['cache-control'], 'no-store');
  const initial = JSON.parse(listed.body);
  assert.equal(initial.state, 'ready');
  assert.equal(initial.expiresAtMs - initial.observedAtMs, 300_000);
  assert.deepEqual(initial.repositories, [
    { repositoryId: fixture.repositoryA, fullName: 'tenant-a/repo-a' },
  ]);
  const csrf = JSON.parse(
    (await call('GET', `/tenants/${fixture.tenantA}/auth/session`, listHeaders)).body,
  ).csrf;
  const refresh = () =>
    call('POST', listPath + '/refresh', { ...listHeaders, origin, 'x-ctr-csrf': csrf });
  assert.equal((await call('POST', listPath + '/refresh', { ...listHeaders, origin })).status, 403);
  listingAvailable = false;
  assert.deepEqual(JSON.parse((await refresh()).body), { state: 'unavailable', repositories: [] });
  assert.deepEqual(JSON.parse((await call('GET', listPath, listHeaders)).body), {
    state: 'unavailable',
    repositories: [],
  });
  assert.equal((await call('GET', reviewPath, listHeaders)).status, 403);
  assert.equal(readCount, 0);
  listingAvailable = true;
  assert.deepEqual(JSON.parse((await refresh()).body).repositories, initial.repositories);
  const view = await call('GET', reviewPath, { cookie: signed.session });
  assert.equal(view.status, 200);
  assert.equal(view.headers['cache-control'], 'no-store');
  assert.deepEqual(
    JSON.parse(view.body).reviews.map((item) => item.id),
    [sameHeadSecondPr.runId, seeded.runId],
  );
  assert.deepEqual(
    JSON.parse(view.body).reviews.map(({ pullRequestNumber, routing }) => ({
      pullRequestNumber,
      routing,
    })),
    [
      { pullRequestNumber: 2, routing: null },
      { pullRequestNumber: 1, routing: null },
    ],
  );
  assert.equal(view.body.includes(foreign.runId), false);
  assert.equal(readCount, 1);

  stage = 'replay-tenant-and-provider-denial';
  const exchangesBeforeReplay = exchangeCount;
  assert.equal((await call('GET', signed.path, { cookie: signed.cookie })).status, 400);
  assert.equal(exchangeCount, exchangesBeforeReplay);
  assert.equal(
    (
      await call('GET', `/tenants/${fixture.tenantB}/repositories/${fixture.repositoryB}/reviews`, {
        cookie: signed.session,
        'x-tenant-id': fixture.tenantB,
        'x-role': 'owner',
      })
    ).status,
    403,
  );
  assert.equal(readCount, 1);
  remoteRead = false;
  assert.equal((await call('GET', reviewPath, { cookie: signed.session })).status, 403);
  assert.equal(readCount, 1);
  remoteRead = true;

  stage = 'live-installation-revocation';
  await fixture.admin.query(
    `UPDATE "${fixture.schema}".installations SET suspended_at=statement_timestamp() WHERE id=$1`,
    [fixture.installationA],
  );
  assert.equal((await call('GET', reviewPath, { cookie: signed.session })).status, 403);
  // The same repository's still-active planner installation cannot authorize review access.
  assert.equal(readCount, 1);
  await fixture.admin.query(
    `UPDATE "${fixture.schema}".installations SET suspended_at=NULL WHERE id=$1`,
    [fixture.installationA],
  );

  stage = 'csrf-and-committed-logout';
  const current = await call('GET', `/tenants/${fixture.tenantA}/auth/session`, {
    cookie: signed.session,
  });
  assert.equal(current.status, 200);
  assert.equal(
    (
      await call('POST', `/tenants/${fixture.tenantA}/auth/logout`, {
        cookie: signed.session,
        origin,
      })
    ).status,
    403,
  );
  assert.equal(await sessionCount(), 1);
  const logout = await call('POST', `/tenants/${fixture.tenantA}/auth/logout`, {
    cookie: signed.session,
    origin,
    'x-ctr-csrf': JSON.parse(current.body).csrf,
  });
  assert.equal(logout.status, 204);
  assert.ok(
    logout.headers['set-cookie'].some(
      (item) => item.startsWith('__Host-ctr_review_session=;') && item.includes('Max-Age=0'),
    ),
  );
  assert.equal(await sessionCount(), 0);
  assert.equal((await call('GET', reviewPath, { cookie: signed.session })).status, 403);

  stage = 'wrong-state-and-cross-tenant-login';
  const wrong = await begin(fixture.tenantA, 'wrong-state-code');
  assert.equal(
    (
      await call('GET', wrong.path.replace(/state=[^&]+/, `state=${'z'.repeat(43)}`), {
        cookie: wrong.cookie,
      })
    ).status,
    400,
  );
  const foreignLogin = await begin(fixture.tenantB, 'foreign-code');
  assert.equal((await call('GET', foreignLogin.path, { cookie: foreignLogin.cookie })).status, 403);
  assert.equal(await sessionCount(), 0);

  stage = 'disconnect-before-exchange-completion';
  cancelledExchange = new Promise((resolve) => {
    markHeld = resolve;
  });
  providerClosed = new Promise((resolve) => {
    markProviderClosed = resolve;
  });
  const cancelled = await begin(fixture.tenantA, 'cancel-code');
  const address = app.server.address();
  const disconnected = request({
    host: '127.0.0.1',
    port: address.port,
    method: 'GET',
    path: cancelled.path,
    headers: { cookie: cancelled.cookie },
  });
  disconnected.on('error', () => {});
  disconnected.end();
  await deadline(cancelledExchange);
  disconnected.destroy();
  await deadline(providerClosed);
  assert.equal(heldResponse.destroyed, true);
  assert.equal(await sessionCount(), 0);

  stage = 'revoked-user-and-unavailable-audit';
  const revoked = await login('revoke-code');
  remoteUser = false;
  assert.equal((await call('GET', reviewPath, { cookie: revoked.session })).status, 403);
  assert.equal(await sessionCount(), 0);
  remoteUser = true;
  const unavailable = await login('audit-unavailable-code');
  await audit.close();
  const readsBeforeUnavailable = readCount;
  assert.equal((await call('GET', reviewPath, { cookie: unavailable.session })).status, 503);
  assert.equal(readCount, readsBeforeUnavailable);

  stage = 'privacy-and-protocol';
  const hiddenCode = 'UNMATCHED_CALLBACK_SECRET';
  const missing = await call(
    'POST',
    `/auth/github/callback?code=${hiddenCode}&state=STATE_SENTINEL`,
  );
  assert.equal(missing.status, 404);
  const recorded = logs.join('') + missing.body;
  for (const secret of [accessToken, clientSecret, hiddenCode, 'STATE_SENTINEL', signed.session])
    assert.equal(recorded.includes(secret), false);
  assert.equal(providerFailure, undefined);
  process.stdout.write('identity integration: protocol, sessions, isolation and audit verified\n');
} catch {
  process.stderr.write(`Identity integration failed at ${stage}\n`);
  process.exitCode = 1;
} finally {
  agent.destroy();
  heldResponse?.destroy();
  if (app)
    await app.close().catch(() => {
      process.exitCode = 1;
    });
  else if (service)
    await service.close().catch(() => {
      process.exitCode = 1;
    });
  if (provider) {
    const closed = new Promise((resolve) => provider.close(resolve));
    provider.closeAllConnections();
    await closed;
  }
  if (fixture)
    await fixture.close().catch(() => {
      process.exitCode = 1;
    });
}
