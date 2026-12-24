import { generateKeyPairSync, verify } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createPlannerCommentClientInternal,
  PlannerTransportError,
  type PlannerBinding,
} from '../src/planner-client.js';

const binding: PlannerBinding = {
  app: 'planner',
  appId: 31,
  installationId: 42,
  repositoryId: 123,
  owner: 'owner',
  repo: 'repo',
};
const key = generateKeyPairSync('rsa', { modulusLength: 2048 });
const secret = `ghs_123_${'a'.repeat(180)}.${'b'.repeat(180)}.${'c'.repeat(159)}-_`;
let directory: string;
let environment: NodeJS.ProcessEnv;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ctr-planner-transport-'));
  const path = join(directory, 'planner.pem');
  await writeFile(path, key.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  environment = {
    CTR_PLANNER_APP_CLIENT_ID: 'Iv1.planner',
    CTR_PLANNER_APP_PRIVATE_KEY_PATH: path,
  };
});
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const json = (body: unknown, status = 200, headers?: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, ...(headers ? { headers } : {}) });
const issue = { id: 55, number: 7, user: { id: 12 }, title: 'Scope a project', body: 'Idea' };
const comment = (id = 90, extra: Record<string, unknown> = {}) => ({
  id,
  issue_url: 'https://api.github.com/repos/owner/repo/issues/7',
  user: { id: 12, login: 'octocat', type: 'User' },
  body: '/approve-plan 1 digest',
  performed_via_github_app: null,
  ...extra,
});
const ownedComment = (body = 'Dry run') =>
  comment(91, {
    user: { id: 20, login: 'planner[bot]', type: 'Bot' },
    body,
    performed_via_github_app: { id: 31 },
  });
type Handler = (url: URL, init: RequestInit) => Response | Promise<Response>;
function harness(
  handler: Handler = () => json(issue),
  overrides: Record<string, unknown> = {},
  appId = 31,
) {
  const transport = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    expect(init?.redirect).toBe('error');
    expect(init?.cache).toBe('no-store');
    const url = new URL(String(input));
    expect(url.origin).toBe('https://api.github.com');
    const headers = new Headers(init?.headers);
    expect(headers.get('x-github-api-version')).toBe('2026-03-10');
    if (url.pathname === '/app') {
      const jwt = headers.get('authorization')!.slice(7).split('.');
      expect(
        verify(
          'RSA-SHA256',
          Buffer.from(`${jwt[0]}.${jwt[1]}`),
          key.publicKey,
          Buffer.from(jwt[2]!, 'base64url'),
        ),
      ).toBe(true);
      expect(JSON.parse(Buffer.from(jwt[1]!, 'base64url').toString()).iss).toBe('Iv1.planner');
      return json({ id: appId });
    }
    if (url.pathname === '/app/installations/42/access_tokens') {
      expect(init?.method).toBe('POST');
      expect(JSON.parse(String(init?.body))).toEqual({
        repository_ids: [123],
        permissions: { issues: 'write', metadata: 'read' },
      });
      return json(
        {
          token: secret,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
          permissions: { issues: 'write', metadata: 'read' },
          repositories: [{ id: 123 }],
          ...overrides,
        },
        201,
      );
    }
    expect(headers.get('authorization')).toBe(`Bearer ${overrides.token ?? secret}`);
    if (url.pathname === '/repos/owner/repo')
      return json({ id: 123, full_name: 'owner/repo', archived: false, disabled: false });
    return handler(url, init!);
  });
  return { client: createPlannerCommentClientInternal(binding, environment, transport), transport };
}

describe('planner-only scoped comments transport', () => {
  it('verifies the App JWT, scopes an opaque stateless credential and returns no credential API', async () => {
    const { client, transport } = harness();
    expect(secret.length).toBeGreaterThan(512);
    expect(await client.getIssue(7)).toEqual({
      id: 55,
      number: 7,
      authorId: 12,
      title: 'Scope a project',
      body: 'Idea',
    });
    expect(transport).toHaveBeenCalledTimes(4);
    expect(Object.keys(client).sort()).toEqual([
      'close',
      'createComment',
      'getComment',
      'getIssue',
      'getPermission',
      'listComments',
    ]);
    client.close();
  });

  it('copies binding/environment and never uses review credentials', async () => {
    const input = { ...binding };
    const env: NodeJS.ProcessEnv = {
      ...environment,
      CTR_REVIEW_APP_CLIENT_ID: 'wrong',
      CTR_REVIEW_APP_PRIVATE_KEY_PATH: '/unreadable',
    };
    const h = harness();
    const client = createPlannerCommentClientInternal(input, env, h.transport);
    input.installationId = 999;
    input.owner = 'other';
    env.CTR_PLANNER_APP_CLIENT_ID = 'changed';
    await client.getIssue(7);
    const noPlanner = createPlannerCommentClientInternal(
      binding,
      {
        CTR_REVIEW_APP_CLIENT_ID: 'wrong',
        CTR_REVIEW_APP_PRIVATE_KEY_PATH: environment.CTR_PLANNER_APP_PRIVATE_KEY_PATH,
      },
      h.transport,
    );
    await expect(noPlanner.getIssue(7)).rejects.toMatchObject({ reason: 'configuration' });
    client.close();
    noPlanner.close();
    h.client.close();
  });

  it.each(['ghs_legacyOpaqueToken1234567890', 'opaque.future-token_123'])(
    'accepts header-safe opaque credentials without inferring a JWT format: %s',
    async (token) => {
      const { client } = harness(undefined, { token });
      expect(await client.getIssue(7)).toMatchObject({ number: 7 });
      client.close();
    },
  );

  it.each([
    { ...binding, app: 'review' },
    { ...binding, owner: '..' },
    { ...binding, repo: 'a/b' },
    { ...binding, appId: 0 },
    { ...binding, installationId: 1.1 },
    { ...binding, repositoryId: Infinity },
  ])('refuses an unsafe or non-planner binding %#', (input) => {
    expect(() => createPlannerCommentClientInternal(input as PlannerBinding, environment)).toThrow(
      PlannerTransportError,
    );
  });

  it('fails before minting when the configured signing App has another numeric identity', async () => {
    const { client, transport } = harness(undefined, {}, 99);
    await expect(client.getIssue(7)).rejects.toMatchObject({ reason: 'response' });
    expect(transport).toHaveBeenCalledTimes(1);
    client.close();
  });

  it.each([
    { token: 'unsafe\r\nvalue' },
    { token: 'x'.repeat(4097) },
    { expires_at: new Date(Date.now() + 59_000).toISOString() },
    { expires_at: new Date(Date.now() + 66 * 60_000).toISOString() },
    { expires_at: '2026-02-31T00:00:00Z' },
    { permissions: { issues: 'read' } },
    { permissions: { issues: 'write', contents: 'read' } },
    { permissions: { issues: 'write', metadata: 'write' } },
    { repositories: [{ id: 999 }] },
    { repositories: [{ id: 123 }, { id: 124 }] },
  ])('rejects contradictory token scope or unsafe credential metadata %#', async (overrides) => {
    const { client } = harness(undefined, overrides);
    await expect(client.getIssue(7)).rejects.toMatchObject({ reason: 'response' });
    client.close();
  });

  it('caches only until the sixty-second margin, and clears after401 without a hidden retry', async () => {
    const { client, transport } = harness();
    await client.getIssue(7);
    await client.getIssue(7);
    expect(transport).toHaveBeenCalledTimes(6);
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 59 * 60_000);
    await client.getIssue(7);
    expect(transport).toHaveBeenCalledTimes(10);
    client.close();
    let authorized = false;
    const next = harness(() => (authorized ? json(issue) : json({ message: secret }, 401)));
    await expect(next.client.getIssue(7)).rejects.toMatchObject({ reason: 'http', status: 401 });
    expect(next.transport).toHaveBeenCalledTimes(4);
    authorized = true;
    await next.client.getIssue(7);
    expect(next.transport).toHaveBeenCalledTimes(8);
    next.client.close();
  });

  it.each([
    { id: 999, full_name: 'owner/repo', archived: false },
    { id: 123, full_name: 'other/repo', archived: false },
    { id: 123, full_name: 'owner/repo', archived: true },
    { id: 123, full_name: 'owner/repo', archived: false, disabled: true },
  ])('rechecks repository authority before the actual request %#', async (repository) => {
    const h = harness();
    const client = createPlannerCommentClientInternal(binding, environment, async (url, init) =>
      new URL(String(url)).pathname === '/repos/owner/repo'
        ? json(repository)
        : h.transport(url, init),
    );
    await expect(client.getIssue(7)).rejects.toMatchObject({ reason: 'response' });
    expect(h.transport.mock.calls.some(([url]) => String(url).endsWith('/issues/7'))).toBe(false);
    client.close();
    h.client.close();
  });

  it('reads authoritative actor/comment identity and limits it to the bound repository', async () => {
    const { client } = harness(() => json(comment()));
    expect(await client.getComment(90)).toEqual({
      id: 90,
      issueNumber: 7,
      actorId: 12,
      actorLogin: 'octocat',
      actorType: 'User',
      body: '/approve-plan 1 digest',
      appId: null,
    });
    client.close();
  });

  it.each([
    ['2026-12-24T10:12:13Z', '2026-12-24T10:12:13Z'],
    ['2026-02-30T10:12:13Z', undefined],
    ['2026-12-24T10:12:13.000Z', undefined],
    ['2026-12-24T10:12:13+00:00', undefined],
    [null, undefined],
  ])(
    'only exposes canonical, valid GitHub comment update timestamps %#',
    async (source, expected) => {
      const { client } = harness(() => json(comment(90, { updated_at: source })));
      expect((await client.getComment(90)).updatedAt).toBe(expected);
      client.close();
    },
  );

  it.each([
    { id: 91 },
    { issue_url: 'https://evil.test/repos/owner/repo/issues/7' },
    { issue_url: 'https://api.github.com/repos/other/repo/issues/7' },
    { issue_url: 'https://api.github.com/repos/owner/repo/issues/7?other=1' },
    { user: { id: 12, login: 'a/b', type: 'User' } },
    { performed_via_github_app: { id: '31' } },
    { body: null },
  ])('rejects malformed or cross-repository comments %#', async (extra) => {
    const { client } = harness(() => json(comment(90, extra)));
    await expect(client.getComment(90)).rejects.toMatchObject({ reason: 'response' });
    client.close();
  });

  it.each(['admin', 'maintain', 'write', 'read', 'none'] as const)(
    'gets current %s permission for the exact actor',
    async (permission) => {
      const { client } = harness((url) => {
        expect(url.pathname).toBe('/repos/owner/repo/collaborators/octocat/permission');
        return json({
          permission,
          role_name: 'a custom role',
          user: { id: 12, login: 'OCTOCAT', type: 'User' },
        });
      });
      expect(await client.getPermission('octocat', 12)).toMatchObject({
        permission,
        actorId: 12,
        checkedAt: expect.stringMatching(/^\d{4}-/),
      });
      client.close();
    },
  );

  it.each([
    { permission: 'write', user: { id: 13, login: 'octocat', type: 'User' } },
    { permission: 'write', user: { id: 12, login: 'other', type: 'User' } },
    { permission: 'write', user: { id: 12, login: 'octocat', type: 'Bot' } },
    { permission: ['write'], user: { id: 12, login: 'octocat', type: 'User' } },
  ])('refuses inconsistent live permission identity %#', async (response) => {
    const { client } = harness(() => json(response));
    await expect(client.getPermission('octocat', 12)).rejects.toMatchObject({ reason: 'response' });
    client.close();
  });

  it('treats permission404 as none after checking App/repository, but preserves403 as unavailable', async () => {
    const first = harness(() => json({}, 404));
    expect(await first.client.getPermission('octocat', 12)).toMatchObject({ permission: 'none' });
    first.client.close();
    const second = harness(() => json({ message: secret }, 403, { 'Retry-After': '60' }));
    await expect(second.client.getPermission('octocat', 12)).rejects.toMatchObject({
      reason: 'http',
      status: 403,
      retryAfterMs: 60_000,
    });
    second.client.close();
  });

  it('paginates by reconstructed fixed-origin paths, never following a supplied link URL', async () => {
    const { client, transport } = harness((url) => {
      expect(url.pathname).toBe('/repos/owner/repo/issues/7/comments');
      if (url.searchParams.get('page') === '1')
        return json(
          Array.from({ length: 100 }, (_, i) => comment(i + 1)),
          200,
          { link: '<https://evil.test/steal>; rel="next"' },
        );
      return json([comment(101)]);
    });
    expect(await client.listComments(7)).toHaveLength(101);
    expect(transport).toHaveBeenCalledTimes(5);
    client.close();
  });

  it('does not infer absence from duplicate or unexhausted pages', async () => {
    const duplicated = harness((url) =>
      json(
        url.searchParams.get('page') === '1'
          ? Array.from({ length: 100 }, (_, i) => comment(i + 1))
          : [comment(1)],
      ),
    );
    await expect(duplicated.client.listComments(7)).rejects.toMatchObject({ reason: 'response' });
    duplicated.client.close();
    const endless = harness((url) =>
      json(
        Array.from({ length: 100 }, (_, i) =>
          comment((Number(url.searchParams.get('page')) - 1) * 100 + i + 1),
        ),
      ),
    );
    await expect(endless.client.listComments(7)).rejects.toMatchObject({ reason: 'response' });
    expect(endless.transport).toHaveBeenCalledTimes(23);
    endless.client.close();
  });

  it('creates only a comment, preserving exact returned App ownership and body for read-back', async () => {
    const { client, transport } = harness((url, init) => {
      expect(url.pathname).toBe('/repos/owner/repo/issues/7/comments');
      expect(init.method).toBe('POST');
      expect(JSON.parse(String(init.body))).toEqual({ body: 'Dry run' });
      return json(ownedComment(), 201);
    });
    expect(await client.createComment(7, 'Dry run')).toMatchObject({
      id: 91,
      appId: 31,
      actorType: 'Bot',
      body: 'Dry run',
    });
    expect(transport.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(2);
    client.close();
  });

  it.each([
    () => {
      throw new Error(secret);
    },
    () => json({ message: secret }, 500),
    () => json(ownedComment(), 200),
    () => json(ownedComment(), 202),
    () => new Response(null, { status: 204 }),
    () => new Response(null, { status: 302, headers: { location: 'https://evil.test' } }),
    () => new Response('malformed', { status: 201 }),
    () => json(ownedComment('changed'), 201),
    () => json({ ...ownedComment(), performed_via_github_app: { id: 99 } }, 201),
    () => json(comment(91), 201),
  ])(
    'never treats an ambiguous POST response as a retryable rejected write %#',
    async (handler) => {
      const { client, transport } = harness(handler);
      const error = await client.createComment(7, 'Dry run').catch((error: unknown) => error);
      expect(error).toMatchObject({ reason: 'uncertain' });
      expect(String(error)).not.toContain(secret);
      expect(transport).toHaveBeenCalledTimes(4);
      client.close();
    },
  );

  it('returns definite rejected POST status/RetryAfter without retry or secret reflection', async () => {
    const { client, transport } = harness(() =>
      json({ message: secret }, 429, { 'retry-after': '120' }),
    );
    const error = await client.createComment(7, 'Dry run').catch((error: unknown) => error);
    expect(error).toMatchObject({ reason: 'rate_limited', status: 429, retryAfterMs: 120_000 });
    expect(String(error)).not.toContain(secret);
    expect(transport).toHaveBeenCalledTimes(4);
    client.close();
  });

  it('honors the later rate-limit reset and refuses malformed retry timing as no-effect evidence', async () => {
    const reset = Math.floor(Date.now() / 1000) + 600;
    const later = harness(() =>
      json({}, 429, {
        'retry-after': '120',
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': String(reset),
      }),
    );
    const delayed = await later.client.createComment(7, 'Dry run').catch((error: unknown) => error);
    expect(delayed).toBeInstanceOf(PlannerTransportError);
    if (!(delayed instanceof PlannerTransportError)) {
      throw new Error('Expected PlannerTransportError');
    }
    expect(delayed).toMatchObject({ reason: 'rate_limited', status: 429 });
    expect(delayed.retryAfterMs).toBeGreaterThan(590_000);
    later.client.close();
    const invalid = harness(() => json({}, 429, { 'retry-after': 'invalid' }));
    const failed = await invalid.client
      .createComment(7, 'Dry run')
      .catch((error: unknown) => error);
    expect(failed).toMatchObject({ reason: 'http', status: 429 });
    invalid.client.close();
  });

  it('rejects invalid inputs, pre-aborted calls and closed calls before network', async () => {
    const { client, transport } = harness();
    const abort = new AbortController();
    abort.abort();
    await expect(client.getIssue(7, abort.signal)).rejects.toMatchObject({ reason: 'cancelled' });
    await expect(client.createComment(7, 'Dry run', abort.signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
    await expect(client.createComment(7, 'x'.repeat(16385))).rejects.toMatchObject({
      reason: 'configuration',
    });
    await expect(client.createComment(7, '\n'.repeat(10000))).rejects.toMatchObject({
      reason: 'configuration',
    });
    await expect(client.getIssue(0)).rejects.toMatchObject({ reason: 'configuration' });
    await expect(client.getPermission('../x', 12)).rejects.toMatchObject({
      reason: 'configuration',
    });
    client.close();
    await expect(client.getIssue(7)).rejects.toMatchObject({ reason: 'closed' });
    expect(transport).not.toHaveBeenCalled();
  });

  it('bounds and cancels oversized or malformed UTF8 responses', async () => {
    let cancelled = false;
    const huge = harness(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              controller.enqueue(new Uint8Array(128 * 1024));
            },
            cancel() {
              cancelled = true;
            },
          }),
        ),
    );
    await expect(huge.client.getIssue(7)).rejects.toMatchObject({ reason: 'response' });
    expect(cancelled).toBe(true);
    huge.client.close();
    const invalid = harness(() => new Response(new Uint8Array([0xc3, 0x28])));
    await expect(invalid.client.getIssue(7)).rejects.toMatchObject({ reason: 'response' });
    invalid.client.close();
  });

  it('honors a total deadline even when transport ignores abort, retaining at most four borrowed slots', async () => {
    let blocked = false;
    const pending: Array<(response: Response) => void> = [];
    const { client } = harness(() =>
      blocked ? new Promise<Response>((resolve) => pending.push(resolve)) : json(issue),
    );
    await client.getIssue(7);
    blocked = true;
    vi.useFakeTimers();
    const calls = Array.from({ length: 4 }, () => client.getComment(90));
    const expected = calls.map((call) => expect(call).rejects.toMatchObject({ reason: 'timeout' }));
    await vi.advanceTimersByTimeAsync(30_000);
    await Promise.all(expected);
    await expect(client.getIssue(7)).rejects.toMatchObject({ reason: 'busy' });
    for (const resolve of pending) resolve(json(comment()));
    await vi.advanceTimersByTimeAsync(0);
    client.close();
  });

  it('classifies close/cancel during an in-flight POST as uncertain and never dispatches again', async () => {
    let writing = false;
    let resolve: ((value: Response) => void) | undefined;
    const { client, transport } = harness((_url, init) => {
      if (init.method === 'POST') {
        writing = true;
        return new Promise<Response>((r) => {
          resolve = r;
        });
      }
      return json(issue);
    });
    await client.getIssue(7);
    const result = client.createComment(7, 'Dry run');
    const expected = expect(result).rejects.toMatchObject({ reason: 'uncertain' });
    await vi.waitFor(() => expect(writing).toBe(true));
    client.close();
    await expected;
    resolve!(json(ownedComment(), 201));
    await Promise.resolve();
    expect(
      transport.mock.calls.filter(([url]) => String(url).endsWith('/issues/7/comments')),
    ).toHaveLength(1);
  });
});
