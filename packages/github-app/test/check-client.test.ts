import { describe, expect, it, vi } from 'vitest';
import {
  CheckClientError,
  createCheckClientInternal,
  type CheckBinding,
  type CompletedCheck,
} from '../src/check-client.js';

vi.mock('../src/app-auth.js', () => ({ createAppJwt: vi.fn(async () => 'synthetic-jwt') }));
const binding: CheckBinding = {
  app: 'review',
  appId: 7,
  installationId: 8,
  repositoryId: 9,
  owner: 'example',
  repo: 'project',
  pullRequestNumber: 10,
  headSha: 'a'.repeat(40),
};
const payload: CompletedCheck = {
  name: 'CompleteTech Review',
  head_sha: binding.headSha,
  status: 'completed',
  conclusion: 'failure',
  external_id: 'run:synthetic-run',
  details_url: 'https://dashboard.example/runs/1',
  output: { title: 'Required work failed', summary: 'Summary', text: 'Details' },
};
const check = (overrides: Record<string, unknown> = {}) => ({
  id: 11,
  app: { id: 7 },
  external_id: payload.external_id,
  head_sha: binding.headSha,
  name: payload.name,
  status: 'completed',
  conclusion: payload.conclusion,
  html_url: 'https://github.com/example/project/runs/11',
  details_url: payload.details_url,
  output: { ...payload.output },
  ...overrides,
});
const reply = (value: unknown, init?: ResponseInit) => new Response(JSON.stringify(value), init);
const token = () => ({
  token: 'synthetic_installation_token',
  expires_at: new Date(Date.now() + 3600000).toISOString(),
  permissions: { checks: 'write', pull_requests: 'read', metadata: 'read' },
  repositories: [{ id: 9 }],
});
function setup(
  handler: (url: URL, init: RequestInit) => Promise<Response> = async () =>
    reply(check(), { status: 201 }),
) {
  const transport = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const parsed = new URL(String(url));
    expect(parsed.origin).toBe('https://api.github.com');
    expect(init?.redirect).toBe('manual');
    expect(new Headers(init?.headers).get('x-github-api-version')).toBe('2026-03-10');
    if (parsed.pathname === '/app') return reply({ id: 7 });
    if (parsed.pathname.endsWith('/access_tokens')) return reply(token(), { status: 201 });
    return handler(parsed, init!);
  });
  return { transport, client: createCheckClientInternal(binding, {}, transport) };
}

describe('fixed check publisher transport', () => {
  it('verifies signing app and mints exact repository/check permission profile', async () => {
    const { client, transport } = setup();
    expect(await client.createCheck(payload)).toMatchObject({
      id: 11,
      appId: 7,
      externalId: payload.external_id,
    });
    expect(transport).toHaveBeenCalledTimes(3);
    expect(String(transport.mock.calls[0]![0])).toBe('https://api.github.com/app');
    expect(String(transport.mock.calls[1]![0])).toBe(
      'https://api.github.com/app/installations/8/access_tokens',
    );
    expect(JSON.parse(String(transport.mock.calls[1]![1]?.body))).toEqual({
      repository_ids: [9],
      permissions: { checks: 'write', pull_requests: 'read' },
    });
    const create = transport.mock.calls[2]!;
    expect(String(create[0])).toBe('https://api.github.com/repos/example/project/check-runs');
    expect(new Headers(create[1]?.headers).get('authorization')).toBe(
      'Bearer synthetic_installation_token',
    );
    expect(JSON.parse(String(create[1]?.body))).toEqual(payload);
    expect(Object.keys(client).sort()).toEqual([
      'createCheck',
      'getCheck',
      'getHead',
      'listChecks',
    ]);
  });
  it.each([
    ['legacy opaque', 'ghs_' + 'a'.repeat(36)],
    [
      'current stateless',
      'ghs_123_' + 'a'.repeat(180) + '.' + 'b'.repeat(180) + '.' + 'c'.repeat(150) + '-_',
    ],
    ['maximum bounded opaque', 'x'.repeat(4096)],
  ])(
    'uses the complete %s installation credential without parsing its format',
    async (_name, credential) => {
      const transport = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const pathname = new URL(String(url)).pathname;
        if (pathname === '/app') return reply({ id: 7 });
        if (pathname.endsWith('/access_tokens'))
          return reply({ ...token(), token: credential }, { status: 201 });
        expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${credential}`);
        return reply(check(), { status: 201 });
      });
      expect(
        await createCheckClientInternal(binding, {}, transport).createCheck(payload),
      ).toMatchObject({ id: 11 });
      expect(transport).toHaveBeenCalledTimes(3);
    },
  );
  it.each([
    '',
    'x'.repeat(4097),
    'token with space',
    'token\tvalue',
    'token\nvalue',
    'token\u007fvalue',
    'tokenévalue',
  ])(
    'refuses unsafe or unbounded opaque installation credentials before repository requests',
    async (credential) => {
      const transport = vi.fn(async (url: string | URL | Request) =>
        new URL(String(url)).pathname === '/app'
          ? reply({ id: 7 })
          : reply({ ...token(), token: credential }, { status: 201 }),
      );
      await expect(
        createCheckClientInternal(binding, {}, transport).createCheck(payload),
      ).rejects.toMatchObject({ reason: 'unavailable' });
      expect(transport).toHaveBeenCalledTimes(2);
    },
  );
  it('rejects wrong signing app before issuing an installation token or check', async () => {
    const transport = vi.fn(async () => reply({ id: 999 }));
    await expect(
      createCheckClientInternal(binding, {}, transport).createCheck(payload),
    ).rejects.toMatchObject({ reason: 'rejected' });
    expect(transport).toHaveBeenCalledTimes(1);
  });
  it.each([
    { permissions: { checks: 'write', pull_requests: 'write' } },
    { permissions: { checks: 'write', pull_requests: 'read', contents: 'write' } },
    { repositories: [{ id: 9 }, { id: 10 }] },
    { repositories: [{ id: 10 }] },
    { expires_at: 'not-a-date' },
    { expires_at: new Date(0).toISOString() },
    { token: 'secret\r\nheader' },
  ])('rejects unverified token grants %j', async (patch) => {
    const transport = vi.fn(async (url: string | URL | Request) =>
      String(url).endsWith('/app')
        ? reply({ id: 7 })
        : reply({ ...token(), ...patch }, { status: 201 }),
    );
    await expect(createCheckClientInternal(binding, {}, transport).getHead()).rejects.toMatchObject(
      { reason: 'unavailable' },
    );
    expect(transport).toHaveBeenCalledTimes(2);
  });
  it('reads head only from matching repository/PR metadata', async () => {
    const { client } = setup(async () =>
      reply({
        number: 10,
        state: 'open',
        head: { sha: 'b'.repeat(40) },
        base: { repo: { id: 9 } },
      }),
    );
    expect(await client.getHead()).toBe('b'.repeat(40));
    const invalid = setup(async () =>
      reply({
        number: 10,
        state: 'open',
        head: { sha: binding.headSha },
        base: { repo: { id: 999 } },
      }),
    );
    await expect(invalid.client.getHead()).rejects.toMatchObject({ reason: 'unavailable' });
  });
  it('exhausts all pages and ignores other app checks without claiming their identity', async () => {
    const first = Array.from({ length: 100 }, (_, index) =>
      check({ id: index + 100, app: { id: 99 } }),
    );
    const { client, transport } = setup(async (url) => {
      expect(url.searchParams.get('filter')).toBe('all');
      expect(url.searchParams.get('per_page')).toBe('100');
      return reply({
        total_count: 101,
        check_runs: url.searchParams.get('page') === '1' ? first : [check()],
      });
    });
    expect(await client.listChecks(payload.external_id)).toHaveLength(1);
    expect(transport).toHaveBeenCalledTimes(4);
  });
  it.each([
    { total_count: 101, check_runs: [check()] },
    { total_count: 2, check_runs: [check(), check()] },
    { total_count: 1, check_runs: [check({ app: { id: 7 }, head_sha: 'b'.repeat(40) })] },
  ])(
    'fails closed rather than inferring absence from truncated/ambiguous data %j',
    async (value) => {
      const { client } = setup(async () => reply(value));
      await expect(client.listChecks(payload.external_id)).rejects.toMatchObject({
        reason: 'unavailable',
      });
    },
  );
  it('reports duplicate app-owned markers as conflict while leaving other apps alone', async () => {
    const owned = setup(async () =>
      reply({
        total_count: 2,
        check_runs: [
          check(),
          check({ id: 12, html_url: 'https://github.com/example/project/runs/12' }),
        ],
      }),
    );
    await expect(owned.client.listChecks(payload.external_id)).rejects.toMatchObject({
      reason: 'conflict',
    });
    const foreign = setup(async () =>
      reply({ total_count: 2, check_runs: [check(), check({ id: 12, app: { id: 99 } })] }),
    );
    await expect(foreign.client.listChecks(payload.external_id)).resolves.toHaveLength(1);
  });
  it('rejects a closed PR even if its head did not change, and rejects malformed state', async () => {
    for (const state of ['closed', undefined, 'invalid']) {
      const { client } = setup(async () =>
        reply({ number: 10, state, head: { sha: binding.headSha }, base: { repo: { id: 9 } } }),
      );
      await expect(client.getHead()).rejects.toMatchObject({
        reason: state === 'closed' ? 'stale' : 'unavailable',
      });
    }
  });
  it('does not follow a malicious next URL or silently ignore an exhausted bound', async () => {
    const entries = Array.from({ length: 100 }, (_, index) =>
      check({ id: index + 100, external_id: 'other' }),
    );
    const { client, transport } = setup(async (url) =>
      reply(
        {
          total_count: 10001,
          check_runs: entries.map((entry, index) => ({
            ...entry,
            id: Number(url.searchParams.get('page')) * 100 + index,
          })),
        },
        { headers: { link: '<https://evil.example/steal>; rel="next"' } },
      ),
    );
    await expect(client.listChecks(payload.external_id)).rejects.toMatchObject({
      reason: 'unavailable',
    });
    expect(transport).toHaveBeenCalledTimes(102);
    expect(
      transport.mock.calls.every(
        ([url]) => new URL(String(url)).origin === 'https://api.github.com',
      ),
    ).toBe(true);
  });
  it('verifies getCheck returned the requested check identity', async () => {
    const { client } = setup(async () =>
      reply(check({ id: 12, html_url: 'https://github.com/example/project/runs/12' })),
    );
    await expect(client.getCheck(11)).rejects.toMatchObject({ reason: 'unavailable' });
  });
  it.each([429, 403])(
    'reports definite rate limiting with Retry-After and no retry (%s)',
    async (status) => {
      const { client, transport } = setup(
        async () => new Response('sensitive body', { status, headers: { 'retry-after': '12' } }),
      );
      await expect(client.createCheck(payload)).rejects.toMatchObject({
        reason: 'rate_limited',
        retryAfterMs: 12000,
      });
      expect(transport).toHaveBeenCalledTimes(3);
    },
  );
  it('preserves a large supported Retry-After instead of reducing it to a minute', async () => {
    const { client } = setup(
      async () => new Response('', { status: 429, headers: { 'retry-after': '86401' } }),
    );
    await expect(client.createCheck(payload)).rejects.toMatchObject({
      reason: 'rate_limited',
      retryAfterMs: 86401000,
    });
  });
  it('rounds subsecond HTTP date waits up to the minimum supported delay', async () => {
    const timestamp = Date.parse('Fri, 13 Nov 2026 12:00:00 GMT');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(timestamp - 500);
    try {
      const { client } = setup(
        async () =>
          new Response('', {
            status: 429,
            headers: { 'retry-after': 'Fri, 13 Nov 2026 12:00:00 GMT' },
          }),
      );
      await expect(client.createCheck(payload)).rejects.toMatchObject({
        reason: 'rate_limited',
        retryAfterMs: 1000,
      });
    } finally {
      clock.mockRestore();
    }
  });
  it.each(['1000000', 'garbage', 'Fri, 13 Nov 2099 12:00:00 GMT', '0'.repeat(101), ''])(
    'does not replace unsupported Retry-After with an early retry (%j)',
    async (header) => {
      for (const status of [403, 429]) {
        const { client } = setup(
          async () => new Response('', { status, headers: { 'retry-after': header } }),
        );
        await expect(client.createCheck(payload)).rejects.toMatchObject({ reason: 'rejected' });
      }
    },
  );
  it('keeps a 5xx ambiguous even if it contains an unsupported Retry-After header', async () => {
    const { client } = setup(
      async () => new Response('', { status: 503, headers: { 'retry-after': 'unsupported' } }),
    );
    await expect(client.createCheck(payload)).rejects.toMatchObject({ reason: 'uncertain' });
  });
  it.each([400, 401, 403, 404, 422])(
    'reports a definite rejection without a retry (%s)',
    async (status) => {
      const { client, transport } = setup(async () => new Response('sensitive body', { status }));
      await expect(client.createCheck(payload)).rejects.toMatchObject({ reason: 'rejected' });
      expect(transport).toHaveBeenCalledTimes(3);
    },
  );
  it.each([302, 500, 502])(
    'reports ambiguous creation as uncertain without retries (%s)',
    async (status) => {
      const { client, transport } = setup(async () => new Response('sensitive body', { status }));
      await expect(client.createCheck(payload)).rejects.toMatchObject({ reason: 'uncertain' });
      expect(transport).toHaveBeenCalledTimes(3);
    },
  );
  it.each([
    { app: { id: 99 } },
    { external_id: 'run:foreign' },
    { head_sha: 'b'.repeat(40) },
    { conclusion: 'success' },
    { output: { title: 'unexpected', summary: 'Summary', text: 'Details' } },
    { details_url: 'https://other.example/' },
  ])('treats malformed/mismatched create acknowledgment as uncertain %j', async (patch) => {
    const { client } = setup(async () => reply(check(patch)));
    await expect(client.createCheck(payload)).rejects.toMatchObject({ reason: 'uncertain' });
  });
  it('redacts transport errors and bounds response bodies', async () => {
    const { client } = setup(async () => {
      throw new Error('synthetic_installation_token PRIVATE_SOURCE');
    });
    await expect(client.createCheck(payload)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof CheckClientError &&
        error.reason === 'uncertain' &&
        !error.message.includes('PRIVATE_SOURCE') &&
        !error.message.includes('synthetic_installation_token'),
    );
    const oversized = setup(
      async () => new Response('x'.repeat(2 * 1024 * 1024 + 1), { status: 201 }),
    );
    await expect(oversized.client.createCheck(payload)).rejects.toMatchObject({
      reason: 'uncertain',
    });
  });
  it('accepts canonical repository casing but rejects foreign or credentialed remote URLs', async () => {
    const valid = setup(async () =>
      reply(check({ html_url: 'https://github.com/Example/Project/runs/11' }), { status: 201 }),
    );
    await expect(valid.client.createCheck(payload)).resolves.toMatchObject({
      url: 'https://github.com/Example/Project/runs/11',
    });
    for (const html_url of [
      'https://evil.example/example/project/runs/11',
      'https://github.com/example/other/runs/11',
      'https://user@github.com/example/project/runs/11',
      'https://github.com/example/project/runs/11?token=private',
    ]) {
      const invalid = setup(async () => reply(check({ html_url }), { status: 201 }));
      await expect(invalid.client.createCheck(payload)).rejects.toMatchObject({
        reason: 'uncertain',
      });
    }
  });
  it('rejects aborted operations without calling the transport', async () => {
    const controller = new AbortController();
    controller.abort();
    const { client, transport } = setup();
    await expect(client.getHead(controller.signal)).rejects.toMatchObject({ reason: 'cancelled' });
    expect(transport).not.toHaveBeenCalled();
  });
  it('preserves uncertainty if cancelled after creating the remote check', async () => {
    const controller = new AbortController();
    const { client, transport } = setup(async () => {
      controller.abort();
      return reply(check(), { status: 201 });
    });
    await expect(client.createCheck(payload, controller.signal)).rejects.toMatchObject({
      reason: 'uncertain',
    });
    expect(transport).toHaveBeenCalledTimes(3);
  });
  it('cancels a never-settling transport even when the test transport ignores signal', async () => {
    const controller = new AbortController();
    const { client } = setup(async () => new Promise(() => {}));
    const pending = client.getHead(controller.signal);
    setTimeout(() => controller.abort(), 10);
    await expect(pending).rejects.toMatchObject({ reason: 'cancelled' });
  });
  it('snapshots trusted inputs before asynchronous authentication', async () => {
    const mutable = { ...binding };
    const mutablePayload = { ...payload, output: { ...payload.output } };
    const { transport } = setup();
    const client = createCheckClientInternal(mutable, {}, transport);
    const pending = client.createCheck(mutablePayload);
    mutable.owner = 'foreign';
    mutable.headSha = 'b'.repeat(40);
    mutablePayload.output.title = 'mutated';
    await expect(pending).resolves.toMatchObject({ output: payload.output });
    expect(String(transport.mock.calls[2]![0])).toContain('/repos/example/project/');
  });
  it.each([
    { ...binding, owner: '..' },
    { ...binding, repo: 'project/escape' },
    { ...binding, repositoryId: 0 },
    { ...binding, headSha: 'not-a-sha' },
    { ...binding, appId: Number.MAX_SAFE_INTEGER + 1 },
  ])('rejects invalid bindings %j', (value) =>
    expect(() => createCheckClientInternal(value, {}, vi.fn())).toThrow(CheckClientError),
  );
  it('rejects unsupported fields and unsupported stale conclusion before making writes', () => {
    const { client, transport } = setup();
    expect(() =>
      client.createCheck({ ...payload, conclusion: 'stale' } as unknown as CompletedCheck),
    ).toThrow(CheckClientError);
    expect(() =>
      client.createCheck({ ...payload, annotations: [] } as unknown as CompletedCheck),
    ).toThrow(CheckClientError);
    expect(transport).not.toHaveBeenCalled();
  });
});
