import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createInstallationClient, type InstallationBinding } from '../src/installation-client.js';
import { captureInstallationLifecycle, type LifecycleBinding } from '../src/lifecycle-client.js';
import { createPlannerCommentClientInternal, type PlannerBinding } from '../src/planner-client.js';
import {
  cachedToken,
  evictInstallation,
  invalidateToken,
  storeToken,
  tokenSafetyMarginMs,
  type TokenScope,
} from '../src/token-cache.js';

const key = generateKeyPairSync('rsa', { modulusLength: 2048 });
let directory: string;
let env: NodeJS.ProcessEnv;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ctr-token-cache-'));
  const path = join(directory, 'key.pem');
  await writeFile(path, key.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  env = {
    CTR_REVIEW_APP_CLIENT_ID: 'Iv1.review',
    CTR_REVIEW_APP_PRIVATE_KEY_PATH: path,
    CTR_PLANNER_APP_CLIENT_ID: 'Iv1.planner',
    CTR_PLANNER_APP_PRIVATE_KEY_PATH: path,
  };
});
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});
afterEach(() => {
  vi.useRealTimers();
});

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const scope = (extra: Partial<TokenScope> = {}): TokenScope => ({
  app: 'review',
  clientId: 'Iv1.review',
  keyPath: '/k.pem',
  installationId: 42,
  repositories: [123],
  permissions: { contents: 'read', pull_requests: 'read' },
  ...extra,
});
const posts = (transport: ReturnType<typeof vi.fn>) =>
  transport.mock.calls.filter((call) => (call[1] as RequestInit | undefined)?.method === 'POST')
    .length;

describe('shared installation token cache', () => {
  it('serves a token only until expiry minus the safety margin', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-13T00:00:00Z'));
    const partition = {};
    const expires = Date.now() + 3600_000;
    storeToken(partition, scope(), { value: 't1', expires });
    expect(cachedToken(partition, scope())).toBe('t1');
    vi.setSystemTime(expires - tokenSafetyMarginMs - 1);
    expect(cachedToken(partition, scope())).toBe('t1');
    vi.setSystemTime(expires - tokenSafetyMarginMs);
    expect(cachedToken(partition, scope())).toBeUndefined();
  });

  it('honours a longer caller validity requirement without evicting the entry', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-13T00:00:00Z'));
    const partition = {};
    storeToken(partition, scope(), { value: 't1', expires: Date.now() + 120_000 });
    expect(cachedToken(partition, scope(), 120_000)).toBeUndefined();
    expect(cachedToken(partition, scope())).toBe('t1');
  });

  it('never stores a token already inside the margin', () => {
    const partition = {};
    storeToken(partition, scope(), { value: 't1', expires: Date.now() + tokenSafetyMarginMs });
    expect(cachedToken(partition, scope())).toBeUndefined();
  });

  it.each([
    ['repository', { repositories: [124] }],
    ['wider repository set', { repositories: [123, 124] }],
    ['installation-wide', { repositories: 'all' as const }],
    ['permissions', { permissions: { contents: 'read' as const } }],
    [
      'write permission',
      { permissions: { contents: 'write' as const, pull_requests: 'read' as const } },
    ],
    ['installation', { installationId: 43 }],
    ['app', { app: 'planner' as const }],
    ['signing identity', { clientId: 'Iv1.other' }],
    ['signing key', { keyPath: '/other.pem' }],
    ['verified App', { appId: 9 }],
  ])('isolates a different %s scope', (_name, extra) => {
    const partition = {};
    storeToken(partition, scope(), { value: 't1', expires: Date.now() + 3600_000 });
    expect(cachedToken(partition, scope(extra))).toBeUndefined();
  });

  it('normalises equivalent scopes and isolates transport partitions', () => {
    const partition = {};
    storeToken(partition, scope({ repositories: [2, 1], installationId: '42' }), {
      value: 't1',
      expires: Date.now() + 3600_000,
    });
    expect(
      cachedToken(
        partition,
        scope({
          repositories: [1, 2],
          permissions: { pull_requests: 'read', contents: 'read' },
        }),
      ),
    ).toBe('t1');
    expect(cachedToken({}, scope({ repositories: [1, 2] }))).toBeUndefined();
  });

  it('invalidates only the credential that was rejected', () => {
    const partition = {};
    storeToken(partition, scope(), { value: 't2', expires: Date.now() + 3600_000 });
    invalidateToken(partition, scope(), 't1');
    expect(cachedToken(partition, scope())).toBe('t2');
    invalidateToken(partition, scope(), 't2');
    expect(cachedToken(partition, scope())).toBeUndefined();
  });

  it('evicts every scope of one installation and keeps others', () => {
    const partition = {};
    const expires = Date.now() + 3600_000;
    storeToken(partition, scope(), { value: 'a', expires });
    storeToken(partition, scope({ repositories: 'all', appId: 1 }), { value: 'b', expires });
    storeToken(partition, scope({ installationId: 43 }), { value: 'c', expires });
    evictInstallation(partition, scope({ appId: 7 }));
    expect(cachedToken(partition, scope())).toBeUndefined();
    expect(cachedToken(partition, scope({ repositories: 'all', appId: 1 }))).toBeUndefined();
    expect(cachedToken(partition, scope({ installationId: 43 }))).toBe('c');
  });

  it('keeps other app and signing identities when evicting the same installation ID', () => {
    const partition = {};
    const expires = Date.now() + 3600_000;
    const planner = scope({ app: 'planner' });
    const rotated = scope({ keyPath: '/rotated.pem' });
    storeToken(partition, scope(), { value: 'review', expires });
    storeToken(partition, planner, { value: 'planner', expires });
    storeToken(partition, rotated, { value: 'rotated', expires });

    evictInstallation(partition, scope());

    expect(cachedToken(partition, scope())).toBeUndefined();
    expect(cachedToken(partition, planner)).toBe('planner');
    expect(cachedToken(partition, rotated)).toBe('rotated');
  });

  it('does not invalidate a different permission scope with the same rejected value', () => {
    const partition = {};
    const expires = Date.now() + 3600_000;
    const otherScope = scope({ permissions: { contents: 'read' } });
    storeToken(partition, scope(), { value: 'same-token', expires });
    storeToken(partition, otherScope, { value: 'same-token', expires });

    invalidateToken(partition, scope(), 'same-token');

    expect(cachedToken(partition, scope())).toBeUndefined();
    expect(cachedToken(partition, otherScope)).toBe('same-token');
  });

  it('bounds the number of cached scopes', () => {
    const partition = {};
    const expires = Date.now() + 3600_000;
    for (let id = 1; id <= 300; id++)
      storeToken(partition, scope({ repositories: [id] }), { value: `t${id}`, expires });
    expect(cachedToken(partition, scope({ repositories: [1] }))).toBeUndefined();
    expect(cachedToken(partition, scope({ repositories: [300] }))).toBe('t300');
  });
});

const installationBinding: InstallationBinding = {
  app: 'review',
  installationId: 42,
  repositoryId: 123,
  owner: 'owner',
  repo: 'repo',
};
function installationTransport(token = 'ghs_sharedSyntheticToken') {
  return vi.fn(async (_url: string | URL | Request, init?: RequestInit) =>
    init?.method === 'POST'
      ? json(
          {
            token,
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
            permissions: { contents: 'read', pull_requests: 'read', metadata: 'read' },
          },
          201,
        )
      : json({ number: 7 }),
  );
}

describe('installation call paths share one per-installation cache', () => {
  it('mints once for separate clients holding the identical binding', async () => {
    const transport = installationTransport();
    const snapshot = createInstallationClient(installationBinding, env, transport);
    const baseConfig = createInstallationClient({ ...installationBinding }, env, transport);
    await snapshot.request({ kind: 'pull', number: 7 });
    snapshot.close();
    await baseConfig.request({ kind: 'pull', number: 7 });
    expect(posts(transport)).toBe(1);
    expect(new Headers(transport.mock.calls[2]![1]?.headers).get('authorization')).toBe(
      'Bearer ghs_sharedSyntheticToken',
    );
    baseConfig.close();
  });

  it('mints separately for a different repository or a different signing identity', async () => {
    const transport = installationTransport();
    const first = createInstallationClient(installationBinding, env, transport);
    const otherRepository = createInstallationClient(
      { ...installationBinding, repositoryId: 124, repo: 'other' },
      env,
      transport,
    );
    const otherIdentity = createInstallationClient(
      installationBinding,
      { ...env, CTR_REVIEW_APP_CLIENT_ID: 'Iv1.rotated' },
      transport,
    );
    await first.request({ kind: 'pull', number: 7 });
    await otherIdentity.request({ kind: 'pull', number: 7 });
    expect(posts(transport)).toBe(2);
    await otherRepository.request({ kind: 'pull', number: 7 });
    expect(posts(transport)).toBe(3);
    expect(JSON.parse(String(transport.mock.calls.at(-2)![1]?.body))).toMatchObject({
      repository_ids: [124],
    });
    for (const client of [first, otherRepository, otherIdentity]) client.close();
  });

  it('drops a shared token rejected with 401 for every holder', async () => {
    let rejected = false;
    const base = installationTransport();
    const transport = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (init?.method !== 'POST' && !rejected) {
        rejected = true;
        return new Response('', { status: 401 });
      }
      return base(url, init);
    });
    const a = createInstallationClient(installationBinding, env, transport);
    const b = createInstallationClient(installationBinding, env, transport);
    await expect(a.request({ kind: 'pull', number: 7 })).rejects.toMatchObject({ status: 401 });
    await b.request({ kind: 'pull', number: 7 });
    expect(posts(transport)).toBe(2);
    a.close();
    b.close();
  });

  it('does not share a contents token with the planner issues path', async () => {
    const transport = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (path === '/app') return json({ id: 31 });
      if (path === '/repos/owner/repo')
        return json({ id: 123, full_name: 'owner/repo', archived: false, disabled: false });
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { permissions: Record<string, string> };
        return json(
          {
            token: body.permissions.issues ? 'ghs_issues' : 'ghs_contents',
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
            permissions: body.permissions,
          },
          201,
        );
      }
      return json({ id: 55, number: 7, user: { id: 12 }, title: 't', body: 'b' });
    });
    const installation = createInstallationClient(installationBinding, env, transport);
    await installation.request({ kind: 'pull', number: 7 });
    const plannerBinding: PlannerBinding = {
      app: 'planner',
      appId: 31,
      installationId: 42,
      repositoryId: 123,
      owner: 'owner',
      repo: 'repo',
    };
    const a = createPlannerCommentClientInternal(plannerBinding, env, transport);
    const b = createPlannerCommentClientInternal(plannerBinding, env, transport);
    await a.getIssue(7);
    await b.getIssue(7);
    expect(posts(transport)).toBe(2);
    const issueReads = transport.mock.calls.filter(([url]) => String(url).endsWith('/issues/7'));
    expect(issueReads.map(([, init]) => new Headers(init?.headers).get('authorization'))).toEqual([
      'Bearer ghs_issues',
      'Bearer ghs_issues',
    ]);
    const wrongApp = createPlannerCommentClientInternal(
      { ...plannerBinding, appId: 32 },
      env,
      transport,
    );
    await expect(wrongApp.getIssue(7)).rejects.toMatchObject({ reason: 'response' });
    for (const client of [installation, a, b, wrongApp]) client.close();
  });
});

const lifecycleBinding: LifecycleBinding = {
  tenantId: '10000000-0000-4000-8000-000000000001',
  organizationId: '20000000-0000-4000-8000-000000000001',
  organizationGithubId: '70',
  installationId: '30000000-0000-4000-8000-000000000001',
  githubInstallationId: '42',
  app: 'review',
  githubAppId: '123',
  revision: '0',
  state: 'active',
};
function lifecycleTransport(state: { suspended?: boolean; rejectNext?: boolean } = {}) {
  let minted = 0;
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === '/app') return json({ id: 123 });
    if (url.pathname === '/app/installations/42')
      return json({
        id: 42,
        app_id: 123,
        account: { id: 70 },
        repository_selection: 'selected',
        updated_at: '2026-11-13T00:00:00Z',
        suspended_at: state.suspended ? '2026-11-13T00:00:00Z' : null,
      });
    if (url.pathname === '/app/installations/42/access_tokens' && init?.method === 'POST')
      return json(
        {
          token: `ghs_lifecycle_${++minted}`,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
          permissions: { metadata: 'read' },
        },
        201,
      );
    if (url.pathname === '/installation/repositories') {
      if (state.rejectNext) {
        state.rejectNext = false;
        return new Response('', { status: 401 });
      }
      return json({
        total_count: 1,
        repositories: [
          {
            id: 100,
            name: 'repository-100',
            full_name: 'organization/repository-100',
            owner: { id: 70, login: 'organization' },
            default_branch: 'main',
            archived: false,
          },
        ],
      });
    }
    return json({}, 500);
  });
}

describe('lifecycle reconciliation reuses its metadata token', () => {
  it('mints once across reconciliations, re-mints after 401 and after suspension', async () => {
    const state: { suspended?: boolean; rejectNext?: boolean } = {};
    const transport = lifecycleTransport(state);
    const options = { environment: env, transport: transport as unknown as typeof fetch };
    await captureInstallationLifecycle(lifecycleBinding, options);
    await captureInstallationLifecycle(lifecycleBinding, options);
    expect(posts(transport)).toBe(1);
    expect(
      JSON.parse(String(transport.mock.calls.find((c) => c[1]?.method === 'POST')![1]!.body)),
    ).toEqual({
      permissions: { metadata: 'read' },
    });

    state.rejectNext = true;
    await expect(captureInstallationLifecycle(lifecycleBinding, options)).rejects.toMatchObject({
      reason: 'http',
      status: 401,
    });
    await captureInstallationLifecycle(lifecycleBinding, options);
    expect(posts(transport)).toBe(2);

    state.suspended = true;
    expect((await captureInstallationLifecycle(lifecycleBinding, options)).state).toBe('suspended');
    state.suspended = false;
    await captureInstallationLifecycle(lifecycleBinding, options);
    expect(posts(transport)).toBe(3);
  });
});
