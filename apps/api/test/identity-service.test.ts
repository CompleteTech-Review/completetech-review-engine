import { createHash } from 'node:crypto';
import { Agent, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AuthorizationAuditStore, IdentitySessionStore } from '@ctr/db';
import { parseConfig } from '@ctr/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { createIdentityCipher } from '../src/identity-crypto.js';
import type { GitHubUserClient } from '../src/github-user-client.js';
import { createIdentityService } from '../src/identity-service.js';
import {
  identityMemory,
  IDENTITY_TENANT,
  IDENTITY_OTHER_TENANT,
  IDENTITY_REPOSITORY,
  IDENTITY_USER,
} from './support/identity-memory.js';

const ORIGIN = 'https://identity.example.test';
const CODE = 'callback-code-must-never-be-logged';
const TOKEN = `ghu_123_${'a'.repeat(170)}.${'b'.repeat(170)}.${'c'.repeat(170)}`;
const apps: FastifyInstance[] = [];
const agents: Agent[] = [];
afterEach(async () => {
  for (const agent of agents.splice(0)) agent.destroy();
  await Promise.all(apps.splice(0).map((app) => app.close()));
  vi.restoreAllMocks();
});

type Headers = { 'set-cookie'?: string | string[] | undefined; location?: string | undefined };
function cookie(headers: Headers, suffix: 'session' | 'oauth', namespace = 'review'): string {
  const values = headers['set-cookie'];
  const selected = (Array.isArray(values) ? values : values ? [values] : []).find(
    (item) => item.startsWith(`__Host-ctr_${namespace}_${suffix}=`) && !item.includes('Max-Age=0'),
  );
  if (!selected) throw new Error(`Missing ${suffix} cookie`);
  return selected.split(';')[0]!;
}
function setup(namespace: 'review' | 'planner' = 'review') {
  const memory = identityMemory();
  const logs: string[] = [];
  const audit = {
    writeTenant: vi.fn<AuthorizationAuditStore['writeTenant']>().mockResolvedValue(),
    writeSecurity: vi.fn<AuthorizationAuditStore['writeSecurity']>().mockResolvedValue(),
    close: vi.fn<() => Promise<void>>().mockResolvedValue(),
  };
  const client = {
    authorizeUrl: vi.fn<GitHubUserClient['authorizeUrl']>((input) => {
      const result = new URL('https://github.com/login/oauth/authorize');
      result.searchParams.set('state', input.state);
      result.searchParams.set('code_challenge', input.codeChallenge);
      result.searchParams.set('code_challenge_method', 'S256');
      return result.href;
    }),
    exchange: vi
      .fn<GitHubUserClient['exchange']>()
      .mockResolvedValue({ accessToken: TOKEN, expiresIn: 28800 }),
    user: vi.fn<GitHubUserClient['user']>().mockResolvedValue(IDENTITY_USER),
    repository: vi
      .fn<GitHubUserClient['repository']>()
      .mockResolvedValue({ id: '1234', fullName: 'trusted/repository', canRead: true }),
  } satisfies GitHubUserClient;
  const cipher = createIdentityCipher({
    activeKeyId: 'test-key',
    keys: { 'test-key': Buffer.alloc(32, 71).toString('base64') },
  });
  const service = createIdentityService({
    publicOrigin: ORIGIN,
    clientId: 'test-client',
    appNamespace: namespace,
    githubAppId: '9001',
    cipher,
    client,
    store: memory.store,
    audit,
  });
  const app = buildApp({
    config: parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'info' }),
    authorization: service.authorization,
    logStream: { write: (line) => logs.push(line) },
  });
  service.register(app);
  const command = vi.fn(() => ({ executed: true }));
  for (const action of ['review', 'tech_writer'] as const)
    app.post(
      `/tenants/:tenantId/commands/${action}`,
      {
        config: {
          authorization: {
            kind: 'protected',
            action,
            target: () => ({ tenantId: IDENTITY_TENANT, scope: 'tenant' }),
          },
        },
      },
      command,
    );
  apps.push(app);
  return { app, service, memory, audit, client, cipher, logs, command, namespace };
}
type Fixture = ReturnType<typeof setup>;
async function start(fixture: Fixture, previous?: string) {
  const response = await fixture.app.inject({
    method: 'POST',
    url: `/tenants/${IDENTITY_TENANT}/auth/login`,
    headers: { origin: ORIGIN, ...(previous ? { cookie: previous } : {}) },
  });
  expect(response.statusCode).toBe(302);
  const location = new URL(response.headers.location!);
  return {
    state: location.searchParams.get('state')!,
    stateCookie: cookie(response.headers, 'oauth', fixture.namespace),
    response,
  };
}
async function finish(
  fixture: Fixture,
  started: Awaited<ReturnType<typeof start>>,
  previous?: string,
) {
  return fixture.app.inject({
    url: `/auth/github/callback?state=${encodeURIComponent(started.state)}&code=${CODE}`,
    headers: { cookie: [started.stateCookie, previous].filter(Boolean).join('; ') },
  });
}
async function login(fixture: Fixture, previous?: string) {
  const started = await start(fixture, previous);
  const response = await finish(fixture, started, previous);
  expect(response.statusCode).toBe(302);
  return {
    ...started,
    sessionCookie: cookie(response.headers, 'session', fixture.namespace),
    response,
  };
}
const reviewsUrl = (tenant = IDENTITY_TENANT) =>
  `/tenants/${tenant}/repositories/${IDENTITY_REPOSITORY}/reviews`;
const sessionUrl = `/tenants/${IDENTITY_TENANT}/auth/session`;
const logoutUrl = `/tenants/${IDENTITY_TENANT}/auth/logout`;

function snapshotPorts(fixture: Fixture) {
  const candidate = {
    repositoryId: IDENTITY_REPOSITORY,
    installationId: '50000000-0000-4000-8000-000000000001',
    githubRepoId: '1234',
    githubInstallationId: '5678',
    fullName: 'trusted/repository',
  };
  let revision = 0;
  let saved: Awaited<ReturnType<NonNullable<IdentitySessionStore['permissionSnapshot']>>> = null;
  const begin = vi.fn<NonNullable<IdentitySessionStore['beginPermissionRefresh']>>(async () => {
    saved = null;
    return { refreshId: String(++revision), repositories: [candidate] };
  });
  const complete = vi.fn<NonNullable<IdentitySessionStore['completePermissionRefresh']>>(
    async (input) => {
      if (input.refreshId !== String(revision)) return false;
      const observedAtMs = Date.now();
      saved = {
        refreshId: input.refreshId,
        observedAtMs,
        expiresAtMs: observedAtMs + 300_000,
        repositories: input.repositories,
      };
      return true;
    },
  );
  const read = vi.fn<NonNullable<IdentitySessionStore['permissionSnapshot']>>(async () => saved);
  const list = vi.fn<NonNullable<GitHubUserClient['accessibleRepositories']>>().mockResolvedValue([
    { githubInstallationId: '5678', githubRepoId: '1234', fullName: 'trusted/repository' },
    { githubInstallationId: '5678', githubRepoId: '9999', fullName: 'other/repository' },
  ]);
  Object.assign(fixture.memory.store, {
    beginPermissionRefresh: begin,
    completePermissionRefresh: complete,
    permissionSnapshot: read,
  });
  Object.assign(fixture.client, { accessibleRepositories: list });
  return { begin, complete, read, list };
}

describe('identity session service', () => {
  it('returns only current locally bound repositories and fails closed on expiration', async () => {
    const fixture = setup();
    const ports = snapshotPorts(fixture);
    const { sessionCookie } = await login(fixture);
    const url = `/tenants/${IDENTITY_TENANT}/auth/repositories`;
    const first = await fixture.app.inject({ url, headers: { cookie: sessionCookie } });
    expect(first.statusCode).toBe(200);
    expect(first.headers['cache-control']).toBe('no-store');
    expect(first.json()).toEqual({
      state: 'ready',
      observedAtMs: expect.any(Number),
      servedAtMs: expect.any(Number),
      expiresAtMs: expect.any(Number),
      repositories: [{ repositoryId: IDENTITY_REPOSITORY, fullName: 'trusted/repository' }],
    });
    expect(ports.list).toHaveBeenCalledWith(TOKEN, '9001', ['5678'], expect.any(AbortSignal));
    vi.spyOn(Date, 'now').mockReturnValue(first.json().expiresAtMs);
    expect((await fixture.app.inject({ url, headers: { cookie: sessionCookie } })).json()).toEqual({
      state: 'unavailable',
      repositories: [],
    });
    expect(
      (await fixture.app.inject({ url: reviewsUrl(), headers: { cookie: sessionCookie } }))
        .statusCode,
    ).toBe(403);
  });

  it('invalidates on failed refresh, requires CSRF, and does not let an older refresh restore access', async () => {
    const fixture = setup();
    const ports = snapshotPorts(fixture);
    const { sessionCookie } = await login(fixture);
    const info = await fixture.app.inject({ url: sessionUrl, headers: { cookie: sessionCookie } });
    const url = `/tenants/${IDENTITY_TENANT}/auth/repositories`;
    const headers = {
      cookie: sessionCookie,
      origin: ORIGIN,
      'x-ctr-csrf': info.json().csrf as string,
    };
    expect(
      (
        await fixture.app.inject({
          method: 'POST',
          url: `${url}/refresh`,
          headers: { cookie: sessionCookie, origin: ORIGIN },
        })
      ).statusCode,
    ).toBe(403);
    let release!: (
      value: readonly { githubInstallationId: string; githubRepoId: string; fullName: string }[],
    ) => void;
    ports.list.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const older = Promise.resolve(
      fixture.app.inject({ method: 'POST', url: `${url}/refresh`, headers }),
    );
    try {
      await vi.waitFor(() => expect(release).toBeDefined());
      ports.list.mockRejectedValueOnce(new Error('provider failed'));
      const newer = await fixture.app.inject({ method: 'POST', url: `${url}/refresh`, headers });
      expect(newer.json()).toEqual({ state: 'unavailable', repositories: [] });
      release([
        { githubInstallationId: '5678', githubRepoId: '1234', fullName: 'trusted/repository' },
      ]);
      expect((await older).json()).toEqual({ state: 'unavailable', repositories: [] });
      expect(
        (await fixture.app.inject({ url, headers: { cookie: sessionCookie } })).json(),
      ).toEqual({ state: 'unavailable', repositories: [] });
      expect(
        (await fixture.app.inject({ url: reviewsUrl(), headers: { cookie: sessionCookie } }))
          .statusCode,
      ).toBe(403);
    } finally {
      release?.([]);
      await Promise.allSettled([older]);
    }
  });

  it('denies review reads when the snapshot port is missing', async () => {
    const fixture = setup();
    Object.assign(fixture.memory.store, { permissionSnapshot: undefined });
    const { sessionCookie } = await login(fixture);
    const response = await fixture.app.inject({
      url: reviewsUrl(),
      headers: { cookie: sessionCookie },
    });
    expect(response.statusCode).toBe(403);
    expect(fixture.memory.store.reviews).not.toHaveBeenCalled();
  });

  it('invalidates a snapshot before manual refresh user lookup fails, only with valid CSRF', async () => {
    const fixture = setup();
    const ports = snapshotPorts(fixture);
    const { sessionCookie } = await login(fixture);
    const info = await fixture.app.inject({ url: sessionUrl, headers: { cookie: sessionCookie } });
    const url = `/tenants/${IDENTITY_TENANT}/auth/repositories`;
    const calls = ports.begin.mock.calls.length;
    await fixture.app.inject({
      method: 'POST',
      url: `${url}/refresh`,
      headers: { cookie: sessionCookie, origin: ORIGIN },
    });
    expect(ports.begin).toHaveBeenCalledTimes(calls);
    expect(
      (await fixture.app.inject({ url, headers: { cookie: sessionCookie } })).json().state,
    ).toBe('ready');
    fixture.client.user.mockRejectedValueOnce(new Error('lookup failed'));
    const failed = await fixture.app.inject({
      method: 'POST',
      url: `${url}/refresh`,
      headers: {
        cookie: sessionCookie,
        origin: ORIGIN,
        'x-ctr-csrf': info.json().csrf as string,
      },
    });
    expect(failed.statusCode).toBe(503);
    expect((await fixture.app.inject({ url, headers: { cookie: sessionCookie } })).json()).toEqual({
      state: 'unavailable',
      repositories: [],
    });
    expect(
      (await fixture.app.inject({ url: reviewsUrl(), headers: { cookie: sessionCookie } }))
        .statusCode,
    ).toBe(403);
  });

  it('finishes login without publishing a stalled repository lookup after the callback deadline', async () => {
    const fixture = setup();
    const ports = snapshotPorts(fixture);
    const started = await start(fixture);
    function gate() {
      let resolve!: () => void;
      const promise = new Promise<void>((release) => {
        resolve = release;
      });
      return { promise, resolve };
    }
    const exchanging = gate();
    const listing = gate();
    const slow = gate();
    fixture.client.exchange.mockImplementationOnce(async () => {
      exchanging.resolve();
      await new Promise((resolve) => setTimeout(resolve, 2600));
      return { accessToken: TOKEN, expiresIn: 28800 };
    });
    fixture.client.user.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2600));
      return IDENTITY_USER;
    });
    ports.list.mockImplementationOnce(async () => {
      listing.resolve();
      await slow.promise;
      return [
        { githubInstallationId: '5678', githubRepoId: '1234', fullName: 'trusted/repository' },
      ];
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      const callback = finish(fixture, started);
      await exchanging.promise;
      await vi.advanceTimersByTimeAsync(5200);
      await listing.promise;
      await vi.advanceTimersByTimeAsync(2800);
      const response = await callback;
      expect(response.statusCode).toBe(302);
      expect(ports.list.mock.calls[0]![3]?.aborted).toBe(true);
      slow.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(ports.complete).not.toHaveBeenCalled();
      const result = await fixture.app.inject({
        url: `/tenants/${IDENTITY_TENANT}/auth/repositories`,
        headers: { cookie: cookie(response.headers, 'session') },
      });
      expect(result.json()).toEqual({ state: 'unavailable', repositories: [] });
    } finally {
      slow.resolve();
      vi.useRealTimers();
    }
  });

  it.each(['ready', 'in flight'])(
    'hides prior data (%s) across workers if invalidation cannot commit',
    async (state) => {
      const fixture = setup();
      const ports = snapshotPorts(fixture);
      const { sessionCookie } = await login(fixture);
      const url = `/tenants/${IDENTITY_TENANT}/auth/repositories`;
      const info = await fixture.app.inject({
        url: sessionUrl,
        headers: { cookie: sessionCookie },
      });
      const headers = {
        cookie: sessionCookie,
        origin: ORIGIN,
        'x-ctr-csrf': info.json().csrf as string,
      };
      // Both requests can load the same session before the first starts a
      // generation, then the second fails to write while the first is listing.
      let release!: () => void;
      let earlier: Promise<unknown> | undefined;
      if (state === 'in flight') {
        ports.list.mockImplementationOnce(async () => {
          await new Promise<void>((done) => {
            release = done;
          });
          return [
            { githubInstallationId: '5678', githubRepoId: '1234', fullName: 'trusted/repository' },
          ];
        });
        earlier = Promise.resolve(
          fixture.app.inject({ method: 'POST', url: `${url}/refresh`, headers }),
        );
        await vi.waitFor(() => expect(release).toBeDefined());
      }
      ports.begin.mockRejectedValueOnce(new Error('invalidation failed before commit'));
      const failed = await fixture.app.inject({ method: 'POST', url: `${url}/refresh`, headers });
      if (earlier) {
        release();
        await earlier;
        expect(ports.complete).toHaveBeenCalledTimes(2);
      }
      expect(failed.statusCode).toBe(503);
      const cookies = [failed.headers['set-cookie']].flat();
      const denied = cookies.find((entry) => entry?.startsWith('__Host-ctr_review_unavailable_'));
      expect(denied).toContain('HttpOnly; Secure; SameSite=Lax; Max-Age=300');
      const blocked = { ...headers, cookie: `${sessionCookie}; ${denied!.split(';')[0]}` };
      // A second worker sees the same committed session and observation.
      const other = setup();
      Object.assign(other.memory.store, fixture.memory.store);
      const hidden = await other.app.inject({ url, headers: blocked });
      expect(hidden.json()).toEqual({ state: 'unavailable', repositories: [] });
      expect((await other.app.inject({ url: reviewsUrl(), headers: blocked })).statusCode).toBe(
        403,
      );
      // Only a request carrying the denial marker can clear it. A delayed
      // success from an earlier request must not restore the view.
      const recovered = await fixture.app.inject({
        method: 'POST',
        url: `${url}/refresh`,
        headers: blocked,
      });
      expect(recovered.json().state).toBe('ready');
      expect([recovered.headers['set-cookie']].flat()).toContainEqual(
        expect.stringContaining(
          `${denied!.split('=')[0]}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
        ),
      );
      expect((await other.app.inject({ url, headers: blocked })).json().state).toBe('unavailable');
      expect((await other.app.inject({ url, headers })).json().state).toBe('ready');
    },
  );

  it('establishes a session when the repository provider fails', async () => {
    const fixture = setup();
    const ports = snapshotPorts(fixture);
    ports.list.mockRejectedValueOnce(new Error('provider failed'));
    const { sessionCookie } = await login(fixture);
    const result = await fixture.app.inject({
      url: `/tenants/${IDENTITY_TENANT}/auth/repositories`,
      headers: { cookie: sessionCookie },
    });
    expect(result.json()).toEqual({ state: 'unavailable', repositories: [] });
  });

  it('joins PKCE login, encrypted session, current membership and an audited scoped read', async () => {
    const fixture = setup();
    const signedIn = await login(fixture);
    const stateCall = fixture.memory.store.putState.mock.calls[0]![0];
    const verifier = fixture.client.exchange.mock.calls[0]![0].codeVerifier;
    expect(new URL(signedIn.response.headers.location!, ORIGIN).pathname).toBe(sessionUrl);
    expect(fixture.client.authorizeUrl.mock.calls[0]![0].codeChallenge).toBe(
      createHash('sha256').update(verifier).digest('base64url'),
    );
    expect(stateCall.encryptedVerifier).not.toContain(verifier);
    expect(stateCall.stateHash).not.toBe(signedIn.state);
    expect(fixture.memory.states.size).toBe(0);
    const persisted = [...fixture.memory.sessions.values()][0]!;
    expect(persisted.encryptedToken).not.toContain(TOKEN);
    expect(
      fixture.cipher.open(
        'oauth_token',
        `${ORIGIN}|test-client|review|9001|${IDENTITY_TENANT}|${persisted.id}|${persisted.githubUserId}`,
        persisted.encryptedToken,
      ),
    ).toBe(TOKEN);
    const setCookies = signedIn.response.headers['set-cookie'] as string[];
    expect(setCookies.some((item) => item.includes('HttpOnly; Secure; SameSite=Lax'))).toBe(true);
    expect(signedIn.sessionCookie).not.toContain(TOKEN);
    const read = await fixture.app.inject({
      url: reviewsUrl(),
      headers: { cookie: signedIn.sessionCookie },
    });
    expect(read.statusCode).toBe(200);
    expect(read.json()).toEqual({
      reviews: [
        {
          id: '60000000-0000-4000-8000-000000000001',
          headSha: 'a'.repeat(40),
          status: 'completed',
          decision: 'non_blocking',
        },
      ],
    });
    expect(read.headers['cache-control']).toBe('no-store');
    expect(read.headers['referrer-policy']).toBe('no-referrer');
    expect(fixture.client.repository).toHaveBeenCalledWith(
      TOKEN,
      'trusted/repository',
      expect.any(AbortSignal),
    );
    expect(fixture.audit.writeTenant).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: 'review_read',
        tenantId: IDENTITY_TENANT,
        actor: { type: 'user', id: 'github:42' },
        outcome: 'allow',
      }),
      expect.any(AbortSignal),
    );
  });

  it('completes an empty browser form login at the fixed tenant dashboard', async () => {
    const fixture = setup();
    const ports = snapshotPorts(fixture);
    const response = await fixture.app.inject({
      method: 'POST',
      url: `/tenants/${IDENTITY_TENANT}/auth/login?destination=dashboard`,
      headers: { origin: ORIGIN, 'content-type': 'text/plain' },
      payload: '',
    });
    expect(response.statusCode).toBe(302);
    expect(response.headers['cache-control']).toBe('no-store');
    const started = {
      response,
      state: new URL(response.headers.location!).searchParams.get('state')!,
      stateCookie: cookie(response.headers, 'oauth'),
    };
    const sealed = started.stateCookie.split('=')[1]!.slice(37);
    const decoded = JSON.parse(
      fixture.cipher.open('state_cookie', `${ORIGIN}|test-client|review|9001`, sealed),
    );
    expect(decoded.destination).toBe('dashboard');
    expect(fixture.memory.store.putState.mock.calls[0]![0]).not.toHaveProperty('destination');
    const callback = await finish(fixture, started);
    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe(`/dashboard/${IDENTITY_TENANT}`);
    expect(callback.headers['cache-control']).toBe('no-store');
    expect(cookie(callback.headers, 'session')).toBeTruthy();
    expect(ports.list).toHaveBeenCalled();
    expect((await finish(fixture, started)).statusCode).toBe(400);
    expect(fixture.client.exchange).toHaveBeenCalledOnce();
  });

  it('rejects invalid dashboard destinations and nonempty form submissions before creating state', async () => {
    const fixture = setup();
    for (const [query, contentType, payload] of [
      ['destination=dashboard&destination=dashboard', 'text/plain', ''],
      ['destination=https%3A%2F%2Fevil.example', 'text/plain', ''],
      ['destination=', 'text/plain', ''],
      ['destination=dashboard', 'text/plain', 'destination=other'],
      ['destination=dashboard', 'application/json', '{}'],
    ] as const) {
      const response = await fixture.app.inject({
        method: 'POST',
        url: `/tenants/${IDENTITY_TENANT}/auth/login?${query}`,
        headers: { origin: ORIGIN, 'content-type': contentType },
        payload,
      });
      expect(response.statusCode).toBe(400);
    }
    expect(fixture.memory.store.putState).not.toHaveBeenCalled();
  });

  it('does not accept a dashboard destination from the callback query', async () => {
    const fixture = setup();
    const started = await start(fixture);
    const callback = await fixture.app.inject({
      url: `/auth/github/callback?state=${started.state}&code=${CODE}&destination=dashboard`,
      headers: { cookie: started.stateCookie },
    });
    expect(callback.headers.location).toBe(sessionUrl);
  });

  it('waits for committed authorization before invoking the read store', async () => {
    const fixture = setup();
    const { sessionCookie } = await login(fixture);
    let release!: () => void;
    fixture.audit.writeTenant.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const pending = fixture.app.inject({ url: reviewsUrl(), headers: { cookie: sessionCookie } });
    await vi.waitFor(() => expect(fixture.audit.writeTenant).toHaveBeenCalledTimes(2));
    expect(fixture.memory.store.reviews).not.toHaveBeenCalled();
    release();
    expect((await pending).statusCode).toBe(200);
    expect(fixture.memory.store.reviews).toHaveBeenCalledOnce();
  });

  it('does not create a session when the login audit fails', async () => {
    const fixture = setup();
    const started = await start(fixture);
    fixture.audit.writeTenant.mockRejectedValue(new Error(`database ${TOKEN}`));
    const response = await finish(fixture, started);
    expect(response.statusCode).toBe(503);
    expect(fixture.memory.store.createSession).not.toHaveBeenCalled();
    expect(fixture.memory.sessions.size).toBe(0);
    expect(response.body).not.toContain(TOKEN);
  });

  it('does not read protected data when authorization persistence fails', async () => {
    const fixture = setup();
    const { sessionCookie } = await login(fixture);
    fixture.audit.writeTenant.mockRejectedValue(new Error('unconfirmed commit'));
    expect(
      (await fixture.app.inject({ url: reviewsUrl(), headers: { cookie: sessionCookie } }))
        .statusCode,
    ).toBe(503);
    expect(fixture.memory.store.reviews).not.toHaveBeenCalled();
  });

  it('rejects callback state mismatch before consuming or exchanging it', async () => {
    const fixture = setup();
    const started = await start(fixture);
    const response = await fixture.app.inject({
      url: `/auth/github/callback?code=${CODE}&state=${'x'.repeat(43)}`,
      headers: { cookie: started.stateCookie },
    });
    expect(response.statusCode).toBe(400);
    expect(fixture.memory.store.consumeState).not.toHaveBeenCalled();
    expect(fixture.client.exchange).not.toHaveBeenCalled();
  });

  it('consumes callback state once and refuses a replay', async () => {
    const fixture = setup();
    const signedIn = await login(fixture);
    expect((await finish(fixture, signedIn)).statusCode).toBe(400);
    expect(fixture.client.exchange).toHaveBeenCalledOnce();
    expect(fixture.memory.sessions.size).toBe(1);
  });

  it('requires browser-bound state cookie as well as a callback state', async () => {
    const fixture = setup();
    const started = await start(fixture);
    const response = await fixture.app.inject(
      `/auth/github/callback?state=${started.state}&code=${CODE}`,
    );
    expect(response.statusCode).toBe(400);
    expect(fixture.client.exchange).not.toHaveBeenCalled();
  });

  it('expires the browser authorization state before token exchange', async () => {
    const fixture = setup();
    const started = await start(fixture);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5 * 60_000 + 1);
    expect((await finish(fixture, started)).statusCode).toBe(400);
    expect(fixture.client.exchange).not.toHaveBeenCalled();
  });

  it('replaces rather than adopts an existing browser session on login', async () => {
    const fixture = setup();
    const first = await login(fixture);
    const second = await login(fixture, first.sessionCookie);
    expect(second.sessionCookie).not.toBe(first.sessionCookie);
    expect(fixture.memory.sessions.size).toBe(1);
    expect(
      (await fixture.app.inject({ url: sessionUrl, headers: { cookie: first.sessionCookie } }))
        .statusCode,
    ).toBe(403);
    expect(
      (await fixture.app.inject({ url: sessionUrl, headers: { cookie: second.sessionCookie } }))
        .statusCode,
    ).toBe(200);
  });

  it('audits a verified identity without tenant membership without fabricating a tenant', async () => {
    const fixture = setup();
    fixture.memory.membership.value = null;
    const response = await finish(fixture, await start(fixture));
    expect(response.statusCode).toBe(403);
    expect(fixture.memory.store.createSession).not.toHaveBeenCalled();
    expect(fixture.audit.writeSecurity).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: { status: 'verified', type: 'user', id: 'github:42' },
        action: 'session',
        reason: 'tenant_unresolved',
      }),
      expect.any(AbortSignal),
    );
    expect(fixture.audit.writeTenant).not.toHaveBeenCalled();
  });

  it('exposes routing returned by the authorized review read', async () => {
    const fixture = setup();
    const { sessionCookie } = await login(fixture);
    const routing = {
      tableVersion: 'v1',
      mandatoryAgents: ['security'],
      selectedAgents: ['security'],
      depth: 1,
      justification: null,
    };
    fixture.memory.store.reviews.mockResolvedValueOnce({
      allowed: true,
      reviews: [
        {
          id: '60000000-0000-4000-8000-000000000001',
          headSha: 'a'.repeat(40),
          status: 'completed',
          decision: 'non_blocking',
          routing,
        },
      ],
    });
    const response = await fixture.app.inject({
      url: reviewsUrl(),
      headers: { cookie: sessionCookie },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().reviews[0].routing).toEqual(routing);
    expect(fixture.audit.writeTenant).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: 'review_read', outcome: 'allow' }),
      expect.any(AbortSignal),
    );
  });

  it('refuses forged caller identity and role claims', async () => {
    const fixture = setup();
    const response = await fixture.app.inject({
      url: reviewsUrl(),
      headers: {
        authorization: 'Bearer made-up',
        'x-role': 'platform_operator',
        'x-tenant-id': IDENTITY_TENANT,
      },
    });
    expect(response.statusCode).toBe(403);
    expect(fixture.memory.store.session).not.toHaveBeenCalled();
    expect(fixture.memory.store.reviews).not.toHaveBeenCalled();
    expect(fixture.audit.writeSecurity).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'review_read', reason: 'unauthenticated' }),
      expect.any(AbortSignal),
    );
  });

  it('denies a cross-tenant target and audits in the verified tenant', async () => {
    const fixture = setup();
    const { sessionCookie } = await login(fixture);
    const response = await fixture.app.inject({
      url: reviewsUrl(IDENTITY_OTHER_TENANT),
      headers: { cookie: sessionCookie },
    });
    expect(response.statusCode).toBe(403);
    expect(fixture.memory.store.reviews).not.toHaveBeenCalled();
    expect(
      fixture.memory.store.session.mock.calls.every((call) => call[0] === IDENTITY_TENANT),
    ).toBe(true);
    expect(fixture.audit.writeTenant).toHaveBeenLastCalledWith(
      expect.objectContaining({ tenantId: IDENTITY_TENANT, reason: 'tenant_mismatch' }),
      expect.any(AbortSignal),
    );
  });

  it('does not use a tenant snapshot to read or refresh another tenant', async () => {
    const fixture = setup();
    const ports = snapshotPorts(fixture);
    const { sessionCookie } = await login(fixture);
    const info = await fixture.app.inject({ url: sessionUrl, headers: { cookie: sessionCookie } });
    const headers = {
      cookie: sessionCookie,
      origin: ORIGIN,
      'x-ctr-csrf': info.json().csrf as string,
    };
    const ownUrl = `/tenants/${IDENTITY_TENANT}/auth/repositories`;
    const otherUrl = `/tenants/${IDENTITY_OTHER_TENANT}/auth/repositories`;
    expect((await fixture.app.inject({ url: ownUrl, headers })).json().state).toBe('ready');
    ports.begin.mockClear();
    ports.complete.mockClear();
    ports.read.mockClear();
    ports.list.mockClear();

    for (const request of [
      { method: 'GET' as const, url: otherUrl },
      { method: 'POST' as const, url: `${otherUrl}/refresh` },
    ]) {
      const response = await fixture.app.inject({ ...request, headers });
      expect(response.statusCode).toBe(403);
      expect(response.body).not.toContain('trusted/repository');
      expect(fixture.audit.writeTenant).toHaveBeenLastCalledWith(
        expect.objectContaining({ tenantId: IDENTITY_TENANT, reason: 'tenant_mismatch' }),
        expect.any(AbortSignal),
      );
    }
    expect(ports.begin).not.toHaveBeenCalled();
    expect(ports.complete).not.toHaveBeenCalled();
    expect(ports.read).not.toHaveBeenCalled();
    expect(ports.list).not.toHaveBeenCalled();
    expect((await fixture.app.inject({ url: ownUrl, headers })).json().state).toBe('ready');
  });

  it.each(['billing_admin', 'plan_approver', 'unrecognized_role'])(
    'does not authorize review reads for %s alone',
    async (role) => {
      const fixture = setup();
      fixture.memory.membership.value = { ...fixture.memory.membership.value!, roleKeys: [role] };
      const { sessionCookie } = await login(fixture);
      expect(
        (await fixture.app.inject({ url: reviewsUrl(), headers: { cookie: sessionCookie } }))
          .statusCode,
      ).toBe(403);
      expect(fixture.memory.store.reviews).not.toHaveBeenCalled();
      expect(fixture.client.repository).not.toHaveBeenCalled();
    },
  );

  it('does not convert read grants to review or Tech Writer command authority', async () => {
    const fixture = setup();
    const { sessionCookie } = await login(fixture);
    const info = await fixture.app.inject({ url: sessionUrl, headers: { cookie: sessionCookie } });
    for (const action of ['review', 'tech_writer']) {
      const response = await fixture.app.inject({
        method: 'POST',
        url: `/tenants/${IDENTITY_TENANT}/commands/${action}`,
        headers: { cookie: sessionCookie, origin: ORIGIN, 'x-ctr-csrf': info.json().csrf },
      });
      expect(response.statusCode).toBe(403);
    }
    expect(fixture.command).not.toHaveBeenCalled();
  });

  it('denies inaccessible or differently identified GitHub repositories before reading', async () => {
    const fixture = setup();
    const { sessionCookie } = await login(fixture);
    for (const remote of [
      null,
      { id: '9999', fullName: 'trusted/repository', canRead: true },
      { id: '1234', fullName: 'other/repository', canRead: true },
      { id: '1234', fullName: 'trusted/repository', canRead: false },
    ]) {
      fixture.client.repository.mockResolvedValue(remote);
      expect(
        (await fixture.app.inject({ url: reviewsUrl(), headers: { cookie: sessionCookie } }))
          .statusCode,
      ).toBe(403);
    }
    expect(fixture.memory.store.reviews).not.toHaveBeenCalled();
  });

  it('denies a revoked local binding and rechecks the final read decision', async () => {
    const fixture = setup();
    const { sessionCookie } = await login(fixture);
    fixture.memory.membership.repositoryAvailable = false;
    expect(
      (await fixture.app.inject({ url: reviewsUrl(), headers: { cookie: sessionCookie } }))
        .statusCode,
    ).toBe(403);
    fixture.memory.membership.repositoryAvailable = true;
    fixture.memory.flags.readsAllowed = false;
    expect(
      (await fixture.app.inject({ url: reviewsUrl(), headers: { cookie: sessionCookie } }))
        .statusCode,
    ).toBe(403);
    expect(fixture.audit.writeTenant.mock.calls.slice(-2).map((call) => call[0].outcome)).toEqual([
      'allow',
      'deny',
    ]);
  });

  it('revokes a session when the live GitHub identity is revoked', async () => {
    const fixture = setup();
    const { sessionCookie } = await login(fixture);
    fixture.client.user.mockResolvedValue(null);
    const response = await fixture.app.inject({
      url: reviewsUrl(),
      headers: { cookie: sessionCookie },
    });
    expect(response.statusCode).toBe(403);
    expect(fixture.memory.sessions.size).toBe(0);
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(fixture.memory.store.reviews).not.toHaveBeenCalled();
  });

  it.each(['remote identity', 'local membership'] as const)(
    'does not erase a newer login cookie when a held old request loses %s',
    async (failure) => {
      const fixture = setup();
      const initial = await login(fixture);
      let release!: () => void;
      let entered!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      if (failure === 'remote identity')
        fixture.client.user.mockImplementationOnce(async () => {
          entered();
          await held;
          return null;
        });
      else
        fixture.memory.store.member.mockImplementationOnce(async () => {
          entered();
          await held;
          return null;
        });
      const stale = Promise.resolve(
        fixture.app.inject({ url: reviewsUrl(), headers: { cookie: initial.sessionCookie } }),
      );
      try {
        await started;
        const replacement = await login(fixture, initial.sessionCookie);
        expect(replacement.sessionCookie).not.toBe(initial.sessionCookie);
        release();
        const denied = await stale;
        expect(denied.statusCode).toBe(403);
        expect(denied.headers['set-cookie']).toBeUndefined();
        expect(fixture.memory.store.revokeSession).toHaveBeenCalledTimes(2);
        expect(fixture.memory.store.revokeSession.mock.calls[1]!.slice(0, 2)).toEqual(
          fixture.memory.store.revokeSession.mock.calls[0]!.slice(0, 2),
        );
        expect(
          (
            await fixture.app.inject({
              url: reviewsUrl(),
              headers: { cookie: replacement.sessionCookie },
            })
          ).statusCode,
        ).toBe(200);
        expect(
          (
            await fixture.app.inject({
              url: reviewsUrl(),
              headers: { cookie: initial.sessionCookie },
            })
          ).statusCode,
        ).toBe(403);
        expect(fixture.memory.sessions.size).toBe(1);
      } finally {
        release();
        await stale;
      }
    },
  );

  it('invalidates the session if the token resolves to a different user', async () => {
    const fixture = setup();
    const { sessionCookie } = await login(fixture);
    fixture.client.user.mockResolvedValue({ id: '999', login: 'different-person' });
    expect(
      (await fixture.app.inject({ url: reviewsUrl(), headers: { cookie: sessionCookie } }))
        .statusCode,
    ).toBe(403);
    expect(fixture.memory.sessions.size).toBe(0);
    expect(fixture.memory.store.reviews).not.toHaveBeenCalled();
  });

  it.each([{ id: '70000000-0000-4000-8000-000000000001' }, { githubUserId: '999' }])(
    'rejects a changed row identity before using its encrypted token: %j',
    async (changed) => {
      const fixture = setup();
      const { sessionCookie } = await login(fixture);
      const [key, record] = [...fixture.memory.sessions.entries()][0]!;
      fixture.memory.sessions.set(key, { ...record, ...changed });
      fixture.client.user.mockClear();
      expect(
        (await fixture.app.inject({ url: reviewsUrl(), headers: { cookie: sessionCookie } }))
          .statusCode,
      ).toBe(403);
      expect(fixture.client.user).not.toHaveBeenCalled();
      expect(fixture.memory.store.reviews).not.toHaveBeenCalled();
    },
  );

  it('rejects a substituted victim session row even when its encrypted token authenticates that victim', async () => {
    const fixture = setup();
    const { sessionCookie } = await login(fixture);
    const [key, record] = [...fixture.memory.sessions.entries()][0]!;
    const victimId = '70000000-0000-4000-8000-000000000001';
    const victimUser = '999';
    const victimToken = `ghu_victim_${'v'.repeat(60)}`;
    fixture.memory.sessions.set(key, {
      ...record,
      id: victimId,
      githubUserId: victimUser,
      encryptedToken: fixture.cipher.seal(
        'oauth_token',
        `${ORIGIN}|test-client|review|9001|${IDENTITY_TENANT}|${victimId}|${victimUser}`,
        victimToken,
      ),
    });
    fixture.client.user.mockClear();
    fixture.client.user.mockResolvedValue({ id: victimUser, login: 'victim-person' });
    expect(
      (await fixture.app.inject({ url: reviewsUrl(), headers: { cookie: sessionCookie } }))
        .statusCode,
    ).toBe(403);
    expect(fixture.client.user).not.toHaveBeenCalled();
    expect(fixture.memory.store.reviews).not.toHaveBeenCalled();
  });

  it('rotates cookie and CSRF when current local privilege grants change', async () => {
    const fixture = setup();
    const first = await login(fixture);
    const before = await fixture.app.inject({
      url: sessionUrl,
      headers: { cookie: first.sessionCookie },
    });
    fixture.memory.membership.value = {
      ...fixture.memory.membership.value!,
      fingerprint: 'b'.repeat(64),
      roleKeys: ['repo_admin'],
    };
    const changed = await fixture.app.inject({
      url: sessionUrl,
      headers: { cookie: first.sessionCookie },
    });
    expect(changed.statusCode).toBe(200);
    const rotated = cookie(changed.headers, 'session');
    expect(rotated).not.toBe(first.sessionCookie);
    expect(changed.json().csrf).not.toBe(before.json().csrf);
    expect(
      (await fixture.app.inject({ url: reviewsUrl(), headers: { cookie: first.sessionCookie } }))
        .statusCode,
    ).toBe(403);
    expect(
      (await fixture.app.inject({ url: reviewsUrl(), headers: { cookie: rotated } })).statusCode,
    ).toBe(200);
    expect(
      (
        await fixture.app.inject({
          method: 'POST',
          url: logoutUrl,
          headers: { cookie: rotated, origin: ORIGIN, 'x-ctr-csrf': before.json().csrf },
        })
      ).statusCode,
    ).toBe(403);
    expect(fixture.memory.sessions.size).toBe(1);
  });

  it('does not erase a successful rotation cookie when a concurrent refresh loses its CAS', async () => {
    const fixture = setup();
    const initial = await login(fixture);
    fixture.memory.membership.value = {
      ...fixture.memory.membership.value!,
      fingerprint: 'b'.repeat(64),
    };
    const original = fixture.memory.store.refreshSession.getMockImplementation()!;
    let releaseWinner!: () => void;
    let releaseLoser!: () => void;
    const winnerGate = new Promise<void>((resolve) => {
      releaseWinner = resolve;
    });
    const loserGate = new Promise<void>((resolve) => {
      releaseLoser = resolve;
    });
    let refreshes = 0;
    fixture.memory.store.refreshSession.mockImplementation(async (...args) => {
      await (refreshes++ === 0 ? winnerGate : loserGate);
      return original(...args);
    });
    const winner = Promise.resolve(
      fixture.app.inject({ url: sessionUrl, headers: { cookie: initial.sessionCookie } }),
    );
    let loser: typeof winner | undefined;
    try {
      await vi.waitFor(() => expect(refreshes).toBe(1));
      loser = fixture.app.inject({ url: sessionUrl, headers: { cookie: initial.sessionCookie } });
      const losingResponse = Promise.resolve(loser);
      await vi.waitFor(() => expect(refreshes).toBe(2));
      releaseWinner();
      const response = await winner;
      expect(response.statusCode).toBe(200);
      const rotated = cookie(response.headers, 'session');
      releaseLoser();
      const lost = await losingResponse;
      expect(lost.statusCode).toBe(403);
      expect(lost.headers['set-cookie']).toBeUndefined();
      expect(
        (await fixture.app.inject({ url: sessionUrl, headers: { cookie: rotated } })).statusCode,
      ).toBe(200);
    } finally {
      releaseWinner();
      releaseLoser();
      await Promise.allSettled([winner, ...(loser ? [Promise.resolve(loser)] : [])]);
    }
  });

  it('does not erase a successful rotation cookie when an earlier request later finds the old hash absent', async () => {
    const fixture = setup();
    const initial = await login(fixture);
    fixture.memory.membership.value = {
      ...fixture.memory.membership.value!,
      fingerprint: 'b'.repeat(64),
    };
    const original = fixture.memory.store.session.getMockImplementation()!;
    let releaseLookup!: () => void;
    const lookupGate = new Promise<void>((resolve) => {
      releaseLookup = resolve;
    });
    let lookups = 0;
    fixture.memory.store.session.mockImplementation(async (...args) => {
      if (lookups++ === 0) await lookupGate;
      return original(...args);
    });
    const stale = Promise.resolve(
      fixture.app.inject({ url: sessionUrl, headers: { cookie: initial.sessionCookie } }),
    );
    try {
      await vi.waitFor(() => expect(lookups).toBe(1));
      const winner = await fixture.app.inject({
        url: sessionUrl,
        headers: { cookie: initial.sessionCookie },
      });
      expect(winner.statusCode).toBe(200);
      const rotated = cookie(winner.headers, 'session');
      releaseLookup();
      const lost = await stale;
      expect(lost.statusCode).toBe(403);
      expect(lost.headers['set-cookie']).toBeUndefined();
      expect(
        (await fixture.app.inject({ url: sessionUrl, headers: { cookie: rotated } })).statusCode,
      ).toBe(200);
    } finally {
      releaseLookup();
      await Promise.allSettled([stale]);
    }
  });

  it.each([
    { origin: ORIGIN },
    { origin: 'https://evil.example', 'x-ctr-csrf': 'valid' },
    { 'x-ctr-csrf': 'valid' },
  ])('refuses logout with missing/mismatched Origin or CSRF: %j', async (headers) => {
    const fixture = setup();
    const { sessionCookie } = await login(fixture);
    const response = await fixture.app.inject({
      method: 'POST',
      url: logoutUrl,
      headers: { cookie: sessionCookie, ...headers },
    });
    expect(response.statusCode).toBe(403);
    expect(fixture.memory.sessions.size).toBe(1);
    expect(fixture.memory.store.revokeSession).not.toHaveBeenCalled();
    expect(fixture.audit.writeTenant).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: 'session', outcome: 'deny' }),
      expect.any(AbortSignal),
    );
  });

  it('logs out only after a durable allow decision and then rejects the old cookie', async () => {
    const fixture = setup();
    const { sessionCookie } = await login(fixture);
    const info = await fixture.app.inject({ url: sessionUrl, headers: { cookie: sessionCookie } });
    const response = await fixture.app.inject({
      method: 'POST',
      url: logoutUrl,
      headers: { cookie: sessionCookie, origin: ORIGIN, 'x-ctr-csrf': info.json().csrf },
    });
    expect(response.statusCode).toBe(204);
    expect(fixture.memory.sessions.size).toBe(0);
    expect(fixture.audit.writeTenant.mock.invocationCallOrder.at(-1)!).toBeLessThan(
      fixture.memory.store.revokeSession.mock.invocationCallOrder.at(-1)!,
    );
    expect(
      (await fixture.app.inject({ url: sessionUrl, headers: { cookie: sessionCookie } }))
        .statusCode,
    ).toBe(403);
  });

  it('rejects duplicate cookie names and expired browser sessions before store access', async () => {
    const fixture = setup();
    const { sessionCookie } = await login(fixture);
    fixture.memory.store.session.mockClear();
    expect(
      (
        await fixture.app.inject({
          url: sessionUrl,
          headers: { cookie: `${sessionCookie}; ${sessionCookie}` },
        })
      ).statusCode,
    ).toBe(403);
    expect(fixture.memory.store.session).not.toHaveBeenCalled();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 8 * 60 * 60_000 + 1);
    expect(
      (await fixture.app.inject({ url: sessionUrl, headers: { cookie: sessionCookie } }))
        .statusCode,
    ).toBe(403);
    expect(fixture.memory.store.session).not.toHaveBeenCalled();
  });

  it('binds encrypted cookies to their app even when encryption keys are shared', async () => {
    const review = setup('review');
    const planner = setup('planner');
    const { sessionCookie } = await login(review);
    const forged = sessionCookie.replace(
      '__Host-ctr_review_session=',
      '__Host-ctr_planner_session=',
    );
    expect(
      (await planner.app.inject({ url: sessionUrl, headers: { cookie: forged } })).statusCode,
    ).toBe(403);
    expect(planner.memory.store.session).not.toHaveBeenCalled();
  });

  it('returns unavailable and no business data when an identity dependency fails', async () => {
    const fixture = setup();
    const { sessionCookie } = await login(fixture);
    fixture.client.user.mockRejectedValue(new Error(`upstream body ${TOKEN}`));
    const response = await fixture.app.inject({
      url: reviewsUrl(),
      headers: { cookie: sessionCookie },
    });
    expect(response.statusCode).toBe(503);
    expect(response.body).not.toContain(TOKEN);
    expect(fixture.memory.store.reviews).not.toHaveBeenCalled();
  });

  it('does not log callback codes, state, cookies, tokens or client failure details', async () => {
    const fixture = setup();
    const signedIn = await login(fixture);
    const info = await fixture.app.inject({
      url: sessionUrl,
      headers: { cookie: signedIn.sessionCookie },
    });
    await fixture.app.inject({ url: reviewsUrl(), headers: { cookie: signedIn.sessionCookie } });
    const started = await start(fixture);
    fixture.client.exchange.mockRejectedValue(
      new Error(`secret failure ${CODE} ${TOKEN} ${started.state}`),
    );
    expect((await finish(fixture, started)).statusCode).toBe(503);
    const log = fixture.logs.join('');
    for (const secret of [
      CODE,
      TOKEN,
      signedIn.state,
      started.state,
      signedIn.sessionCookie.split('=')[1]!,
      signedIn.stateCookie.split('=')[1]!,
      fixture.client.exchange.mock.calls[0]![0].codeVerifier,
      info.json().csrf,
    ])
      expect(log).not.toContain(secret);
  });

  it('bounds login starts per peer before creating additional state', async () => {
    const fixture = setup();
    expect(
      (
        await fixture.app.inject({
          method: 'POST',
          url: `/tenants/${IDENTITY_TENANT}/auth/login`,
          headers: { origin: 'https://evil.example' },
        })
      ).statusCode,
    ).toBe(403);
    expect(fixture.memory.store.putState).not.toHaveBeenCalled();
    for (let index = 0; index < 20; index++) await start(fixture);
    expect(
      (
        await fixture.app.inject({
          method: 'POST',
          url: `/tenants/${IDENTITY_TENANT}/auth/login`,
          headers: { origin: ORIGIN },
        })
      ).statusCode,
    ).toBe(429);
    expect(fixture.memory.store.putState).toHaveBeenCalledTimes(20);
  });

  it('does not issue a cookie for an unconfirmed session creation', async () => {
    const fixture = setup();
    fixture.memory.store.createSession.mockResolvedValue(false);
    const response = await finish(fixture, await start(fixture));
    expect(response.statusCode).toBe(503);
    expect(fixture.memory.sessions.size).toBe(0);
    const values = response.headers['set-cookie'];
    expect(
      (Array.isArray(values) ? values : values ? [values] : []).some((value) =>
        value.startsWith('__Host-ctr_review_session='),
      ),
    ).toBe(false);
  });

  it('fails closed if an unknown-tenant login denial cannot be persisted', async () => {
    const fixture = setup();
    fixture.memory.membership.value = null;
    fixture.audit.writeSecurity.mockRejectedValue(new Error('audit unconfirmed'));
    expect((await finish(fixture, await start(fixture))).statusCode).toBe(503);
    expect(fixture.memory.store.createSession).not.toHaveBeenCalled();
  });

  it('closes its store and audit resources once', async () => {
    const fixture = setup();
    await fixture.app.close();
    await fixture.service.close();
    expect(fixture.memory.store.close).toHaveBeenCalledOnce();
    expect(fixture.audit.close).toHaveBeenCalledOnce();
  });

  it.each(['user lookup', 'token exchange'] as const)(
    'aborts held %s on close and waits for its actual cleanup',
    async (port) => {
      const fixture = setup();
      let release!: () => void;
      const cleanupGate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let observedSignal: AbortSignal | undefined;
      let cleanupFinished = false;
      let response: Promise<Awaited<ReturnType<typeof fixture.app.inject>>>;
      if (port === 'user lookup') {
        const signedIn = await login(fixture);
        fixture.memory.store.createSession.mockClear();
        fixture.client.user.mockImplementation(async (_token, signal) => {
          observedSignal = signal;
          await cleanupGate;
          cleanupFinished = true;
          return IDENTITY_USER;
        });
        response = Promise.resolve(
          fixture.app.inject({ url: reviewsUrl(), headers: { cookie: signedIn.sessionCookie } }),
        );
      } else {
        const started = await start(fixture);
        fixture.client.exchange.mockImplementation(async ({ signal }) => {
          observedSignal = signal;
          await cleanupGate;
          cleanupFinished = true;
          return { accessToken: TOKEN, expiresIn: 28800 };
        });
        response = Promise.resolve(finish(fixture, started));
      }
      let closing: Promise<void> | undefined;
      let closeFinished = false;
      try {
        await vi.waitFor(() => expect(observedSignal).toBeInstanceOf(AbortSignal));
        closing = fixture.service.close();
        void closing.then(
          () => {
            closeFinished = true;
          },
          () => {
            closeFinished = true;
          },
        );
        await vi.waitFor(() => expect(observedSignal!.aborted).toBe(true));
        expect(cleanupFinished).toBe(false);
        expect(closeFinished).toBe(false);
        expect(fixture.memory.store.close).toHaveBeenCalledOnce();
        expect(fixture.audit.close).toHaveBeenCalledOnce();
        release();
        await closing;
        expect(cleanupFinished).toBe(true);
        expect(closeFinished).toBe(true);
        expect((await response).statusCode).toBe(503);
        expect(fixture.memory.store.reviews).not.toHaveBeenCalled();
        expect(fixture.memory.store.createSession).not.toHaveBeenCalled();
      } finally {
        release();
        await Promise.allSettled([response, ...(closing ? [closing] : [])]);
      }
    },
  );

  it('makes concurrent close callers await both resource closes without closing either twice', async () => {
    const fixture = setup();
    await fixture.app.ready();
    let releaseStore!: () => void;
    let releaseAudit!: () => void;
    fixture.memory.store.close.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releaseStore = resolve;
        }),
    );
    fixture.audit.close.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releaseAudit = resolve;
        }),
    );
    const first = fixture.service.close();
    const second = fixture.service.close();
    const settled = [false, false];
    const observed = [first, second].map((promise, index) =>
      promise.then(() => {
        settled[index] = true;
      }),
    );
    try {
      await vi.waitFor(() => {
        expect(fixture.memory.store.close).toHaveBeenCalledOnce();
        expect(fixture.audit.close).toHaveBeenCalledOnce();
      });
      expect(settled).toEqual([false, false]);
      releaseStore();
      await Promise.resolve();
      expect(settled).toEqual([false, false]);
      releaseAudit();
      await Promise.all(observed);
      expect(settled).toEqual([true, true]);
      expect(fixture.memory.store.close).toHaveBeenCalledOnce();
      expect(fixture.audit.close).toHaveBeenCalledOnce();
    } finally {
      releaseStore?.();
      releaseAudit?.();
      await Promise.allSettled(observed);
    }
  });

  it.each(['store', 'audit'] as const)(
    'waits for the other resource after %s close fails and exposes only a fixed error',
    async (resource) => {
      const fixture = setup();
      await fixture.app.ready();
      // This fixture intentionally has an unsuccessful close; cleanup below owns that rejection.
      apps.splice(apps.indexOf(fixture.app), 1);
      const failed = resource === 'store' ? fixture.memory.store.close : fixture.audit.close;
      const held = resource === 'store' ? fixture.audit.close : fixture.memory.store.close;
      const secret = 'postgres://operator:synthetic-must-not-leak@internal/service';
      let releaseOther!: () => void;
      failed.mockRejectedValue(new Error(secret));
      held.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            releaseOther = resolve;
          }),
      );
      const first = fixture.service.close();
      const second = fixture.service.close();
      let finished = 0;
      const observed = [first, second].map((promise) =>
        promise.then(
          () => {
            finished++;
            return { succeeded: true as const };
          },
          (error: unknown) => {
            finished++;
            return { succeeded: false as const, error };
          },
        ),
      );
      try {
        await vi.waitFor(() => {
          expect(failed).toHaveBeenCalledOnce();
          expect(held).toHaveBeenCalledOnce();
        });
        expect(finished).toBe(0);
        releaseOther();
        const outcomes = await Promise.all(observed);
        expect(finished).toBe(2);
        for (const outcome of outcomes) {
          expect(outcome.succeeded).toBe(false);
          if (outcome.succeeded) throw new Error('Expected close to reject');
          expect(outcome.error).toBeInstanceOf(Error);
          const error = outcome.error as Error;
          expect(error.message).toBe('Identity unavailable');
          expect(error.cause).toBeUndefined();
          expect(`${error.message}\n${error.stack}`).not.toContain(secret);
        }
        expect(failed).toHaveBeenCalledOnce();
        expect(held).toHaveBeenCalledOnce();
      } finally {
        releaseOther?.();
        await Promise.allSettled(observed);
        await fixture.app.close().catch(() => {}); // Expected fixed close failure was asserted above.
      }
    },
  );

  it('propagates the authorization deadline to held lookup work and drains it on close', async () => {
    const fixture = setup();
    const signedIn = await login(fixture);
    let release!: () => void;
    const cleanupGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let observedSignal: AbortSignal | undefined;
    let cleaned = false;
    fixture.client.user.mockImplementation(async (_token, signal) => {
      observedSignal = signal;
      await cleanupGate;
      cleaned = true;
      return IDENTITY_USER;
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const response = Promise.resolve(
      fixture.app.inject({ url: reviewsUrl(), headers: { cookie: signedIn.sessionCookie } }),
    );
    let closing: Promise<void> | undefined;
    let closeFinished = false;
    try {
      await vi.waitFor(() => expect(observedSignal).toBeInstanceOf(AbortSignal));
      await vi.advanceTimersByTimeAsync(5001);
      expect(observedSignal!.aborted).toBe(true);
      expect((await response).statusCode).toBe(503);
      expect(cleaned).toBe(false);
      closing = fixture.service.close();
      void closing.then(
        () => {
          closeFinished = true;
        },
        () => {
          closeFinished = true;
        },
      );
      await Promise.resolve();
      expect(closeFinished).toBe(false);
      release();
      await vi.advanceTimersByTimeAsync(1);
      await closing;
      expect(cleaned).toBe(true);
      expect(fixture.memory.store.reviews).not.toHaveBeenCalled();
    } finally {
      release();
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.allSettled([response, ...(closing ? [closing] : [])]);
      vi.useRealTimers();
    }
  });

  it('keeps timed-out uncooperative login work bounded until it settles', async () => {
    const fixture = setup();
    await fixture.app.ready();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const releases: ((value: boolean) => void)[] = [];
    fixture.memory.store.putState.mockImplementation(
      () => new Promise<boolean>((resolve) => releases.push(resolve)),
    );
    const pending = Array.from({ length: 16 }, () =>
      Promise.resolve(
        fixture.app.inject({
          method: 'POST',
          url: `/tenants/${IDENTITY_TENANT}/auth/login`,
          headers: { origin: ORIGIN },
        }),
      ),
    );
    try {
      await vi.waitFor(() => expect(releases).toHaveLength(16));
      await vi.advanceTimersByTimeAsync(8001);
      expect((await Promise.all(pending)).every((response) => response.statusCode === 503)).toBe(
        true,
      );
      expect(
        (
          await fixture.app.inject({
            method: 'POST',
            url: `/tenants/${IDENTITY_TENANT}/auth/login`,
            headers: { origin: ORIGIN },
          })
        ).statusCode,
      ).toBe(503);
      expect(fixture.memory.store.putState).toHaveBeenCalledTimes(16);
    } finally {
      for (const release of releases) release(true);
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.allSettled(pending);
      vi.useRealTimers();
    }
  });

  it('does not persist a new session after a callback token exchange settles beyond its deadline', async () => {
    const fixture = setup();
    const started = await start(fixture);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let release!: () => void;
    fixture.client.exchange.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ accessToken: TOKEN, expiresIn: 28800 });
        }),
    );
    const pending = Promise.resolve(finish(fixture, started));
    try {
      await vi.waitFor(() => expect(fixture.client.exchange).toHaveBeenCalledOnce());
      await vi.advanceTimersByTimeAsync(8001);
      expect((await pending).statusCode).toBe(503);
      release();
      await vi.advanceTimersByTimeAsync(1);
      expect(fixture.memory.store.createSession).not.toHaveBeenCalled();
      expect(fixture.audit.writeTenant).not.toHaveBeenCalled();
    } finally {
      release?.();
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.allSettled([pending]);
      vi.useRealTimers();
    }
  });

  it('executes login and audited reads over an owned actual loopback HTTP listener', async () => {
    const fixture = setup();
    await fixture.app.listen({ host: '127.0.0.1', port: 0 });
    const address = fixture.app.server.address() as AddressInfo;
    const agent = new Agent({ keepAlive: true });
    agents.push(agent);
    const send = (path: string, method = 'GET', headers: Record<string, string> = {}) =>
      new Promise<{ statusCode: number; headers: Headers; body: string }>((resolve, reject) => {
        const request = httpRequest(
          { host: '127.0.0.1', port: address.port, path, method, headers, agent },
          (response) => {
            const chunks: Buffer[] = [];
            response.on('data', (chunk: Buffer) => chunks.push(chunk));
            response.once('error', reject);
            response.once('end', () =>
              resolve({
                statusCode: response.statusCode ?? 0,
                headers: response.headers,
                body: Buffer.concat(chunks).toString(),
              }),
            );
          },
        );
        request.once('error', reject);
        request.end();
      });
    const started = await send(`/tenants/${IDENTITY_TENANT}/auth/login`, 'POST', {
      origin: ORIGIN,
    });
    expect(started.statusCode).toBe(302);
    const state = new URL(started.headers.location!).searchParams.get('state')!;
    const finished = await send(`/auth/github/callback?state=${state}&code=${CODE}`, 'GET', {
      cookie: cookie(started.headers, 'oauth'),
    });
    expect(finished.statusCode).toBe(302);
    const read = await send(reviewsUrl(), 'GET', { cookie: cookie(finished.headers, 'session') });
    expect(read.statusCode).toBe(200);
    expect(JSON.parse(read.body).reviews).toHaveLength(1);
    expect(fixture.audit.writeTenant).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: 'review_read', outcome: 'allow' }),
      expect.any(AbortSignal),
    );
  });
});

describe('workflow validation authorization', () => {
  it('uses live tenant admin membership, CSRF and tenant matching without granting repository reads', async () => {
    const fixture = setup();
    fixture.memory.membership.value = {
      ...fixture.memory.membership.value!,
      roleKeys: ['org_owner_admin'],
    };
    const { sessionCookie } = await login(fixture);
    const info = await fixture.app.inject({ url: sessionUrl, headers: { cookie: sessionCookie } });
    const headers = {
      cookie: sessionCookie,
      origin: ORIGIN,
      'x-ctr-csrf': info.json().csrf as string,
      'x-tenant-id': IDENTITY_TENANT,
    };
    const document = {
      schemaVersion: 1,
      key: 'example',
      version: 1,
      nodes: [
        { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
        { id: 'end', type: 'finish', dependsOn: ['start'], config: {} },
      ],
    };
    const send = (requestHeaders: typeof headers) =>
      fixture.app.inject({
        method: 'POST',
        url: '/workflow-versions/validate',
        headers: requestHeaders,
        payload: document,
      });
    const allowed = await send(headers);
    expect(allowed.statusCode).toBe(200);
    expect(allowed.json()).toMatchObject({ graphValid: true, complete: false });
    expect(fixture.audit.writeTenant).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'workflow_validate', outcome: 'allow' }),
      expect.any(AbortSignal),
    );
    expect((await send({ ...headers, 'x-tenant-id': IDENTITY_OTHER_TENANT })).statusCode).toBe(403);
    expect((await send({ ...headers, 'x-ctr-csrf': 'invalid' })).statusCode).toBe(403);
    fixture.memory.membership.value = {
      ...fixture.memory.membership.value!,
      roleKeys: ['read_only_observer'],
    };
    expect((await send(headers)).statusCode).toBe(403);
    fixture.memory.membership.value = {
      ...fixture.memory.membership.value!,
      roleKeys: ['org_owner_admin'],
    };
    fixture.memory.membership.repositoryAvailable = false;
    expect(
      (await fixture.app.inject({ url: reviewsUrl(), headers: { cookie: sessionCookie } }))
        .statusCode,
    ).toBe(403);
  });
});
