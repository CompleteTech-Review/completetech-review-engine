import { generateKeyPairSync, verify } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createInstallationClient, type InstallationBinding } from '../src/installation-client.js';

const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const planner = generateKeyPairSync('rsa', { modulusLength: 2048 });
const binding: InstallationBinding = {
  app: 'review',
  installationId: 42,
  repositoryId: 123,
  owner: 'owner',
  repo: 'repo',
};
let dir: string;
let env: NodeJS.ProcessEnv;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ctr-installation-test-'));
  await writeFile(
    join(dir, 'review.pem'),
    pair.privateKey.export({ type: 'pkcs8', format: 'pem' }),
  );
  await writeFile(
    join(dir, 'planner.pem'),
    planner.privateKey.export({ type: 'pkcs8', format: 'pem' }),
  );
  env = {
    CTR_REVIEW_APP_CLIENT_ID: 'Iv1.review',
    CTR_REVIEW_APP_PRIVATE_KEY_PATH: join(dir, 'review.pem'),
    CTR_PLANNER_APP_CLIENT_ID: 'Iv1.planner',
    CTR_PLANNER_APP_PRIVATE_KEY_PATH: join(dir, 'planner.pem'),
  };
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});
afterEach(() => {
  vi.useRealTimers();
});
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const token = (overrides: Record<string, unknown> = {}) => ({
  token: 'ghs_syntheticScopedToken1234567890',
  expires_at: new Date(Date.now() + 3600000).toISOString(),
  permissions: { contents: 'read', pull_requests: 'read', metadata: 'read' },
  repositories: [{ id: 123 }],
  ...overrides,
});
const pull = { kind: 'pull', number: 7 } as const;

describe('private installation-scoped transport', () => {
  it.each(['review', 'planner'] as const)(
    'signs selected %s app and scopes the token',
    async (app) => {
      const transport = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        expect(init?.redirect).toBe('manual');
        expect(headers.get('x-github-api-version')).toBe('2026-03-10');
        expect(new URL(String(url)).origin).toBe('https://api.github.com');
        if (init?.method === 'POST') {
          expect(String(url)).toBe('https://api.github.com/app/installations/42/access_tokens');
          expect(JSON.parse(init.body as string)).toEqual({
            repository_ids: [123],
            permissions: { contents: 'read', pull_requests: 'read' },
          });
          const jwt = headers.get('authorization')!.slice(7).split('.');
          expect(
            verify(
              'RSA-SHA256',
              Buffer.from(`${jwt[0]}.${jwt[1]}`),
              (app === 'review' ? pair : planner).publicKey,
              Buffer.from(jwt[2]!, 'base64url'),
            ),
          ).toBe(true);
          const claims = JSON.parse(Buffer.from(jwt[1]!, 'base64url').toString()) as {
            iss: string;
            iat: number;
            exp: number;
          };
          expect(claims.iss).toBe(`Iv1.${app}`);
          expect(claims.exp - claims.iat).toBe(600);
          return json(token(), 201);
        }
        expect(String(url)).toBe('https://api.github.com/repos/owner/repo/pulls/7');
        expect(headers.get('authorization')).toBe('Bearer ghs_syntheticScopedToken1234567890');
        return json({ number: 7 });
      });
      const client = createInstallationClient({ ...binding, app }, env, transport);
      expect(await client.request(pull)).toEqual({ number: 7 });
      expect(transport).toHaveBeenCalledTimes(2);
      expect('token' in client).toBe(false);
      client.close();
    },
  );

  it('caches only until the exact 60-second margin and isolates bindings', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-13T00:00:00Z'));
    const transport = vi.fn(async (_url: string | URL | Request, init?: RequestInit) =>
      init?.method === 'POST' ? json(token({ repositories: undefined }), 201) : json({}),
    );
    const client = createInstallationClient(binding, env, transport);
    await client.request(pull);
    vi.setSystemTime(new Date('2026-11-13T00:58:59.999Z'));
    await client.request(pull);
    expect(transport.mock.calls.filter((c) => c[1]?.method === 'POST')).toHaveLength(1);
    vi.setSystemTime(new Date('2026-11-13T00:59:00Z'));
    await client.request(pull);
    expect(transport.mock.calls.filter((c) => c[1]?.method === 'POST')).toHaveLength(2);
    const other = createInstallationClient(
      { ...binding, installationId: 43, repositoryId: 124 },
      env,
      transport,
    );
    await other.request(pull);
    expect(transport.mock.calls.filter((c) => c[1]?.method === 'POST')).toHaveLength(3);
    client.close();
    other.close();
  });

  it.each([
    { name: 'legacy', credential: 'ghs_syntheticScopedToken1234567890' },
    {
      name: 'current stateless shape over 512 characters',
      credential: `ghs_123_${'a'.repeat(180)}.${'b-'.repeat(90)}.${'c'.repeat(150)}`,
    },
    { name: 'opaque visible punctuation', credential: '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~' },
    { name: 'one visible character', credential: 'x' },
    { name: '4096-character ceiling', credential: 'x'.repeat(4096) },
  ])('accepts opaque header-safe installation credentials: $name', async ({ credential }) => {
    const transport = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST') return json(token({ token: credential }), 201);
      expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${credential}`);
      return json({ number: 7 });
    });
    const client = createInstallationClient(binding, env, transport);
    try {
      expect(await client.request(pull)).toEqual({ number: 7 });
      expect(await client.request(pull)).toEqual({ number: 7 });
      expect(transport.mock.calls.filter((call) => call[1]?.method === 'POST')).toHaveLength(1);
      expect(transport).toHaveBeenCalledTimes(3);
      expect(JSON.stringify(client)).not.toContain(credential);
    } finally {
      client.close();
    }
  });

  it.each([
    { name: 'empty', credential: '' },
    { name: 'space', credential: 'ghs_synthetic token' },
    { name: 'tab', credential: 'ghs_synthetic\ttoken' },
    { name: 'newline', credential: 'ghs_synthetic\ntoken' },
    { name: 'trailing newline', credential: 'ghs_syntheticToken1234567890\n' },
    { name: 'trailing carriage return', credential: 'ghs_syntheticToken1234567890\r' },
    { name: 'header injection', credential: 'ghs_synthetic\r\nAuthorization: hostile' },
    { name: 'NUL', credential: 'ghs_synthetic\0token' },
    { name: 'DEL', credential: 'ghs_synthetic\x7ftoken' },
    { name: 'non-ASCII', credential: 'ghs_syntheticé' },
    { name: 'non-ASCII whitespace', credential: 'ghs_synthetic\u00a0token' },
    { name: '4097 characters', credential: 'x'.repeat(4097) },
  ])('rejects unsafe or oversized opaque credentials: $name', async ({ credential }) => {
    const transport = vi.fn(async () => json(token({ token: credential }), 201));
    const client = createInstallationClient(binding, env, transport);
    try {
      await expect(client.request(pull)).rejects.toMatchObject({
        reason: 'response',
        message: 'Snapshot request failed: response',
      });
      expect(transport).toHaveBeenCalledTimes(1);
    } finally {
      client.close();
    }
  });

  it('keeps current opaque credentials out of repository HTTP failures', async () => {
    const credential = `ghs_123_${'a'.repeat(180)}.${'b-'.repeat(90)}.${'c'.repeat(150)}`;
    const transport = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST') return json(token({ token: credential }), 201);
      expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${credential}`);
      return new Response(credential, { status: 403 });
    });
    const client = createInstallationClient(binding, env, transport);
    try {
      const error = await client.request(pull).then(
        () => undefined,
        (value: unknown) => value,
      );
      expect(error).toMatchObject({
        reason: 'http',
        status: 403,
        message: 'Snapshot request failed: http (403)',
      });
      expect(String(error)).not.toContain(credential);
      expect(JSON.stringify(error)).not.toContain(credential);
      expect(transport).toHaveBeenCalledTimes(2);
    } finally {
      client.close();
    }
  });

  it('captures configuration and binding before caller mutation', async () => {
    const mutable = { ...binding };
    const variables = { ...env };
    const transport = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).not.toContain('hostile');
      return init?.method === 'POST' ? json(token(), 201) : json({});
    });
    const client = createInstallationClient(mutable, variables, transport);
    mutable.owner = 'hostile';
    variables.CTR_REVIEW_APP_PRIVATE_KEY_PATH = '/missing';
    await client.request(pull);
    client.close();
  });

  it('invalidates a rejected credential without silently replaying a request', async () => {
    let gets = 0;
    const transport = vi.fn(async (_url: string | URL | Request, init?: RequestInit) =>
      init?.method === 'POST' ? json(token(), 201) : json({}, ++gets === 1 ? 401 : 200),
    );
    const client = createInstallationClient(binding, env, transport);
    await expect(client.request(pull)).rejects.toMatchObject({ reason: 'http', status: 401 });
    expect(transport).toHaveBeenCalledTimes(2);
    await client.request(pull);
    expect(transport).toHaveBeenCalledTimes(4);
    client.close();
  });

  it('uses only pinned SHA comparisons and fixed media types', async () => {
    const transport = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST') return json(token(), 201);
      expect(String(url)).toBe(
        `https://api.github.com/repos/owner/repo/compare/${'a'.repeat(40)}...${'b'.repeat(40)}?per_page=1`,
      );
      return new Headers(init?.headers).get('accept') === 'application/vnd.github.diff'
        ? new Response('synthetic diff')
        : json({ files: [] });
    });
    const client = createInstallationClient(binding, env, transport);
    const operation = {
      kind: 'compare',
      baseSha: 'a'.repeat(40),
      headSha: 'b'.repeat(40),
    } as const;
    expect(await client.request({ ...operation, format: 'json' })).toEqual({ files: [] });
    expect(await client.request({ ...operation, format: 'diff' })).toBe('synthetic diff');
    client.close();
  });

  it('fetches content only by a pinned blob SHA with the same scoped credential', async () => {
    const blobSha = 'c'.repeat(40);
    const transport = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST') return json(token(), 201);
      expect(String(url)).toBe(`https://api.github.com/repos/owner/repo/git/blobs/${blobSha}`);
      expect(new Headers(init?.headers).get('accept')).toBe('application/vnd.github+json');
      return json({ sha: blobSha, encoding: 'base64', content: 'aGk=', size: 2 });
    });
    const client = createInstallationClient(binding, env, transport);
    expect(await client.request({ kind: 'blob', sha: blobSha })).toMatchObject({ sha: blobSha });
    await expect(client.request({ kind: 'blob', sha: 'refs/heads/main' })).rejects.toMatchObject({
      reason: 'configuration',
    });
    expect(transport).toHaveBeenCalledTimes(2);
    client.close();
  });

  it.each([
    { token: 'ghs_injected\nAuthorization' },
    { expires_at: '2026-02-30T00:00:00Z' },
    { expires_at: new Date(0).toISOString() },
    { permissions: { contents: 'write', pull_requests: 'read' } },
    { permissions: { contents: 'read', pull_requests: 'read', issues: 'read' } },
    { permissions: null },
    { repositories: [{ id: 999 }] },
    { repositories: [{ id: 123 }, { id: 999 }] },
  ])(
    'rejects contradictory or malformed mint response %# without a repository request',
    async (override) => {
      const transport = vi.fn(async () => json(token(override), 201));
      const client = createInstallationClient(binding, env, transport);
      await expect(client.request(pull)).rejects.toMatchObject({ reason: 'response' });
      expect(transport).toHaveBeenCalledTimes(1);
      client.close();
    },
  );

  it.each(['../hostile', '.', '..', 'repo?x=1', 'https://evil.example', 'owner/repo', undefined])(
    'rejects invalid binding path %s',
    (owner) => {
      const transport = vi.fn();
      expect(() =>
        createInstallationClient({ ...binding, owner } as InstallationBinding, env, transport),
      ).toThrow('configuration');
      expect(transport).not.toHaveBeenCalled();
    },
  );

  it('rejects invalid request descriptors before signing or network', async () => {
    const transport = vi.fn();
    const client = createInstallationClient(binding, env, transport);
    await expect(client.request({ kind: 'pull', number: -1 })).rejects.toMatchObject({
      reason: 'configuration',
    });
    await expect(
      client.request({
        kind: 'compare',
        baseSha: '../path',
        headSha: 'b'.repeat(40),
        format: 'json',
      }),
    ).rejects.toMatchObject({ reason: 'configuration' });
    expect(transport).not.toHaveBeenCalled();
    client.close();
  });

  it('never falls back to the other app or generic credentials', async () => {
    const transport = vi.fn();
    const client = createInstallationClient(
      { ...binding, app: 'planner' },
      {
        CTR_REVIEW_APP_CLIENT_ID: env.CTR_REVIEW_APP_CLIENT_ID,
        CTR_REVIEW_APP_PRIVATE_KEY_PATH: env.CTR_REVIEW_APP_PRIVATE_KEY_PATH,
        GITHUB_TOKEN: 'synthetic-secret',
      },
      transport,
    );
    await expect(client.request(pull)).rejects.toMatchObject({ reason: 'configuration' });
    expect(transport).not.toHaveBeenCalled();
    client.close();
  });

  it('rejects redirects without following or exposing response text', async () => {
    const transport = vi.fn(
      async () =>
        new Response('SYNTHETIC_SECRET', {
          status: 302,
          headers: { location: 'https://hostile.example' },
        }),
    );
    const client = createInstallationClient(binding, env, transport);
    await expect(client.request(pull)).rejects.toMatchObject({
      message: 'Snapshot request failed: http (302)',
    });
    expect(transport).toHaveBeenCalledTimes(1);
    client.close();
  });

  it('bounds and cancels oversized bodies', async () => {
    let cancelled = false;
    const transport = vi.fn(async (_url: string | URL | Request, init?: RequestInit) =>
      init?.method === 'POST'
        ? json(token(), 201)
        : new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new Uint8Array(2 * 1024 * 1024 + 1));
              },
              cancel() {
                cancelled = true;
              },
            }),
          ),
    );
    const client = createInstallationClient(binding, env, transport);
    await expect(client.request(pull)).rejects.toMatchObject({ reason: 'response' });
    expect(cancelled).toBe(true);
    client.close();
  });

  it('redacts arbitrary transport failures', async () => {
    const client = createInstallationClient(binding, env, async () => {
      throw new Error('SYNTHETIC_KEY_TOKEN_RESPONSE');
    });
    await expect(client.request(pull)).rejects.toMatchObject({
      message: 'Snapshot request failed: transport',
    });
    client.close();
  });

  it('pre-cancellation makes no request', async () => {
    const controller = new AbortController();
    controller.abort();
    const transport = vi.fn();
    const client = createInstallationClient(binding, env, transport);
    await expect(client.request(pull, controller.signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
    expect(transport).not.toHaveBeenCalled();
    client.close();
  });

  it('discards a completed mint when cancellation races its response', async () => {
    let started!: () => void;
    let finish!: (value: Response) => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    let posts = 0;
    const transport = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method !== 'POST') return json({});
      if (++posts === 1) {
        started();
        return pending;
      }
      return json(token(), 201);
    });
    const client = createInstallationClient(binding, env, transport);
    const controller = new AbortController();
    const outcome = expect(client.request(pull, controller.signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
    await ready;
    controller.abort();
    finish(json(token(), 201));
    await outcome;
    await client.request(pull);
    expect(posts).toBe(2);
    client.close();
  });

  it('close wins over a pending mint and never permits its repository call', async () => {
    let started!: () => void;
    let finish!: (value: Response) => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const transport = vi.fn(async () => {
      started();
      return pending;
    });
    const client = createInstallationClient(binding, env, transport);
    const outcome = expect(client.request(pull)).rejects.toMatchObject({ reason: 'closed' });
    await ready;
    client.close();
    finish(json(token(), 201));
    await outcome;
    await expect(client.request(pull)).rejects.toMatchObject({ reason: 'closed' });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid UTF-8 instead of silently hashing replacement text', async () => {
    const transport = vi.fn(async (_url: string | URL | Request, init?: RequestInit) =>
      init?.method === 'POST' ? json(token(), 201) : new Response(new Uint8Array([0xc3, 0x28])),
    );
    const client = createInstallationClient(binding, env, transport);
    await expect(
      client.request({
        kind: 'compare',
        baseSha: 'a'.repeat(40),
        headSha: 'b'.repeat(40),
        format: 'diff',
      }),
    ).rejects.toMatchObject({ reason: 'response' });
    client.close();
  });

  it('preserves a decoded BOM instead of silently removing wire content', async () => {
    const transport = vi.fn(async (_url: string | URL | Request, init?: RequestInit) =>
      init?.method === 'POST'
        ? json(token(), 201)
        : new Response(new Uint8Array([0xef, 0xbb, 0xbf, 0x78])),
    );
    const client = createInstallationClient(binding, env, transport);
    expect(
      await client.request({
        kind: 'compare',
        baseSha: 'a'.repeat(40),
        headSha: 'b'.repeat(40),
        format: 'diff',
      }),
    ).toBe('\ufeffx');
    client.close();
  });

  it.each(['cancel', 'close', 'timeout'] as const)(
    'terminates an active response body on %s',
    async (cause) => {
      if (cause === 'timeout') vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      let started!: () => void;
      const ready = new Promise<void>((resolve) => {
        started = resolve;
      });
      let cancelled = false;
      const transport = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        if (init?.method === 'POST') return json(token(), 201);
        return new Response(
          new ReadableStream({
            start() {
              started();
            },
            cancel() {
              cancelled = true;
            },
          }),
        );
      });
      const controller = new AbortController();
      const client = createInstallationClient(binding, env, transport);
      const outcome = expect(client.request(pull, controller.signal)).rejects.toMatchObject({
        reason: cause === 'close' ? 'closed' : cause === 'cancel' ? 'cancelled' : 'timeout',
      });
      await ready;
      if (cause === 'cancel') controller.abort();
      else if (cause === 'close') client.close();
      else await vi.advanceTimersByTimeAsync(10000);
      await outcome;
      expect(cancelled).toBe(true);
      client.close();
    },
  );

  it('close clears reusable access and rejects future requests', async () => {
    const transport = vi.fn(async (_url: string | URL | Request, init?: RequestInit) =>
      init?.method === 'POST' ? json(token(), 201) : json({}),
    );
    const client = createInstallationClient(binding, env, transport);
    await client.request(pull);
    client.close();
    await expect(client.request(pull)).rejects.toMatchObject({ reason: 'closed' });
    expect(transport).toHaveBeenCalledTimes(2);
  });
});
