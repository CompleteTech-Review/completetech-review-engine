import { generateKeyPairSync, verify } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, expectTypeOf, it, vi } from 'vitest';
import {
  createGitObjectClient,
  createInstallationClient,
  type InstallationBinding,
} from '../src/installation-client.js';

const keys = {
  review: generateKeyPairSync('rsa', { modulusLength: 2048 }),
  planner: generateKeyPairSync('rsa', { modulusLength: 2048 }),
};
let directory: string;
const env: NodeJS.ProcessEnv = {};
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ctr-base-scope-'));
  for (const app of ['review', 'planner'] as const) {
    const path = join(directory, `${app}.pem`);
    await writeFile(path, keys[app].privateKey.export({ type: 'pkcs8', format: 'pem' }));
    env[`CTR_${app.toUpperCase()}_APP_CLIENT_ID`] = `Iv1.${app}`;
    env[`CTR_${app.toUpperCase()}_APP_PRIVATE_KEY_PATH`] = path;
  }
});
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});
afterEach(() => {
  vi.useRealTimers();
});

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const contents = { contents: 'read' };
const snapshot = { contents: 'read', pull_requests: 'read' };
const commit = { kind: 'commit', sha: 'a'.repeat(40) } as const;
const token = (overrides: Record<string, unknown> = {}) => ({
  token: 'synthetic-contents-token',
  expires_at: new Date(Date.now() + 3600_000).toISOString(),
  permissions: contents,
  repositories: [{ id: 123 }],
  ...overrides,
});
const mints = (transport: ReturnType<typeof vi.fn>) =>
  transport.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST');

describe.each(['review', 'planner'] as const)('%s base-policy token scope', (app) => {
  const binding: InstallationBinding = {
    app,
    installationId: 42,
    repositoryId: 123,
    owner: 'owner',
    repo: 'repo',
  };

  it.each([contents, { ...contents, metadata: 'read' }])(
    'accepts only the fixed Git-object scope with optional metadata: %j',
    async (permissions) => {
      const transport = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        if (init?.method === 'POST') {
          expect(String(url)).toBe('https://api.github.com/app/installations/42/access_tokens');
          expect(JSON.parse(String(init.body))).toEqual({
            repository_ids: [123],
            permissions: contents,
          });
          const jwt = new Headers(init.headers).get('authorization')!.slice(7).split('.');
          expect(
            verify(
              'RSA-SHA256',
              Buffer.from(`${jwt[0]}.${jwt[1]}`),
              keys[app].publicKey,
              Buffer.from(jwt[2]!, 'base64url'),
            ),
          ).toBe(true);
          expect(JSON.parse(Buffer.from(jwt[1]!, 'base64url').toString())).toMatchObject({
            iss: `Iv1.${app}`,
          });
          return json(token({ permissions, repositories: undefined }), 201);
        }
        expect(new Headers(init?.headers).get('authorization')).toBe(
          'Bearer synthetic-contents-token',
        );
        return json({ sha: commit.sha });
      });
      const client = createGitObjectClient(binding, env, transport);
      expectTypeOf<Parameters<typeof client.request>[0]>().toEqualTypeOf<
        | { kind: 'commit'; sha: string }
        | { kind: 'tree'; sha: string }
        | { kind: 'blob'; sha: string }
      >();
      for (const kind of ['commit', 'tree', 'blob'] as const)
        await expect(client.request({ kind, sha: commit.sha })).resolves.toEqual({
          sha: commit.sha,
        });
      expect(mints(transport)).toHaveLength(1);
      expect(transport.mock.calls.slice(1).map(([url]) => String(url))).toEqual(
        ['commits', 'trees', 'blobs'].map(
          (kind) => `https://api.github.com/repos/owner/repo/git/${kind}/${commit.sha}`,
        ),
      );
      expect('token' in client).toBe(false);
      client.close();
    },
  );

  it.each([
    { kind: 'app' },
    { kind: 'pull', number: 7 },
    { kind: 'compare', baseSha: commit.sha, headSha: 'b'.repeat(40), format: 'json' },
    { kind: 'compare', baseSha: commit.sha, headSha: 'b'.repeat(40), format: 'diff' },
    { kind: 'unknown' },
    { kind: 'commit', sha: 'main' },
  ])('rejects unsupported operations before mint or network: %j', async (operation) => {
    const transport = vi.fn();
    const client = createGitObjectClient(binding, env, transport);
    await expect(
      client.request(operation as Parameters<typeof client.request>[0]),
    ).rejects.toMatchObject({ reason: 'configuration' });
    expect(transport).not.toHaveBeenCalled();
    client.close();
  });

  it('rejects a changing-kind accessor before it can reach App metadata', async () => {
    let reads = 0;
    const operation = {
      get kind() {
        return ++reads === 1 ? 'commit' : 'app';
      },
      sha: commit.sha,
    };
    const transport = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      json({ id: 1 }),
    );
    const client = createGitObjectClient(binding, env, transport);
    const outcome: unknown = await client
      .request(operation as typeof commit)
      .catch((error: unknown) => error);
    expect(transport.mock.calls.map(([url]) => String(url))).toEqual([]);
    expect(outcome).toMatchObject({ reason: 'configuration' });
    expect(reads).toBe(0);
    client.close();
  });

  it.each([
    { operation: { kind: 'commit', sha: commit.sha }, field: 'sha' },
    { operation: { kind: 'tree', sha: commit.sha }, field: 'sha' },
    { operation: { kind: 'blob', sha: commit.sha }, field: 'sha' },
    { operation: { kind: 'pull', number: 7 }, field: 'number' },
    {
      operation: { kind: 'compare', baseSha: commit.sha, headSha: commit.sha, format: 'json' },
      field: 'baseSha',
    },
    {
      operation: { kind: 'compare', baseSha: commit.sha, headSha: commit.sha, format: 'diff' },
      field: 'headSha',
    },
    {
      operation: { kind: 'compare', baseSha: commit.sha, headSha: commit.sha, format: 'json' },
      field: 'format',
    },
  ])(
    'rejects accessor-bearing operation fields before mint or network: %j',
    async ({ operation, field }) => {
      const transport = vi.fn();
      const getter = vi.fn(() => commit.sha);
      Object.defineProperty(operation, field, { get: getter });
      const client = ['commit', 'tree', 'blob'].includes(operation.kind)
        ? createGitObjectClient(binding, env, transport)
        : createInstallationClient(binding, env, transport);
      await expect(client.request(operation as typeof commit)).rejects.toMatchObject({
        reason: 'configuration',
      });
      expect(getter).not.toHaveBeenCalled();
      expect(transport).not.toHaveBeenCalled();
      client.close();
    },
  );

  it('routes only the captured data descriptors when a proxy changes later reads', async () => {
    const reads: string[] = [];
    const operation = new Proxy(
      { ...commit },
      {
        get() {
          throw new Error('synthetic-property-get-must-not-run');
        },
        getOwnPropertyDescriptor(target, key) {
          const name = String(key);
          const repeated = reads.includes(name);
          reads.push(name);
          return {
            configurable: true,
            enumerable: true,
            writable: true,
            value:
              key === 'kind'
                ? repeated
                  ? 'app'
                  : target.kind
                : repeated
                  ? '../invalid'
                  : target.sha,
          };
        },
      },
    );
    const transport = vi.fn(async (_url: string | URL | Request, init?: RequestInit) =>
      init?.method === 'POST' ? json(token(), 201) : json({}),
    );
    const client = createGitObjectClient(binding, env, transport);
    await client.request(operation);
    expect(reads).toEqual(['kind', 'sha']);
    expect(transport.mock.calls.map(([url]) => String(url))).toEqual([
      'https://api.github.com/app/installations/42/access_tokens',
      `https://api.github.com/repos/owner/repo/git/commits/${commit.sha}`,
    ]);
    client.close();
  });

  it.each(['contents first', 'snapshot first'])(
    'reuses exact scopes across client lifetimes with %s',
    async (order) => {
      const transport = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        if (init?.method === 'POST') {
          const body = JSON.parse(String(init.body)) as { permissions: Record<string, string> };
          const broad = body.permissions.pull_requests === 'read';
          return json(
            token({
              permissions: body.permissions,
              token: broad ? 'synthetic-snapshot-token' : 'synthetic-contents-token',
            }),
            201,
          );
        }
        return json({});
      });
      const factories =
        order === 'contents first'
          ? [createGitObjectClient, createInstallationClient]
          : [createInstallationClient, createGitObjectClient];
      for (let round = 0; round < 2; round++) {
        for (const factory of factories) {
          const client = factory(binding, env, transport);
          await client.request(commit);
          expect(new Headers(transport.mock.calls.at(-1)![1]?.headers).get('authorization')).toBe(
            factory === createGitObjectClient
              ? 'Bearer synthetic-contents-token'
              : 'Bearer synthetic-snapshot-token',
          );
          client.close();
        }
      }
      expect(
        mints(transport).map(([, init]) => JSON.parse(String((init as RequestInit).body))),
      ).toEqual(
        (order === 'contents first' ? [contents, snapshot] : [snapshot, contents]).map(
          (permissions) => ({ repository_ids: [123], permissions }),
        ),
      );
    },
  );

  it.each([
    { permissions: snapshot },
    { permissions: { contents: 'write' } },
    { permissions: { metadata: 'read' } },
    { permissions: { ...contents, metadata: 'write' } },
    { permissions: { ...contents, issues: 'read' } },
    { permissions: null },
    { permissions: [] },
    { repositories: [{ id: 124 }] },
    { repositories: [{ id: 123 }, { id: 124 }] },
    { token: 'synthetic-token\nunsafe' },
    { expires_at: '2026-02-30T00:00:00Z' },
    { expires_at: new Date(0).toISOString() },
  ])(
    'rejects contradictory or malformed mint responses before repository reads: %j',
    async (override) => {
      const transport = vi.fn(async () =>
        json(token({ ...override, provider_detail: 'synthetic-private-body' }), 201),
      );
      const client = createGitObjectClient(binding, env, transport);
      for (let attempt = 0; attempt < 2; attempt++)
        await expect(client.request(commit)).rejects.toMatchObject({
          reason: 'response',
          message: 'Snapshot request failed: response',
        });
      expect(transport).toHaveBeenCalledTimes(2);
      expect(mints(transport)).toHaveLength(2);
      client.close();
    },
  );

  it('does not accept a contents-only response for snapshot capture', async () => {
    const transport = vi.fn(async () => json(token(), 201));
    const client = createInstallationClient(binding, env, transport);
    await expect(client.request({ kind: 'pull', number: 7 })).rejects.toMatchObject({
      reason: 'response',
    });
    expect(transport).toHaveBeenCalledTimes(1);
    client.close();
  });

  it('remints at the exact expiry margin', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = Date.now();
    const transport = vi.fn(async (_url: string | URL | Request, init?: RequestInit) =>
      init?.method === 'POST' ? json(token(), 201) : json({}),
    );
    const client = createGitObjectClient(binding, env, transport);
    await client.request(commit);
    vi.setSystemTime(start + 3540_000 - 1);
    await client.request(commit);
    expect(mints(transport)).toHaveLength(1);
    vi.setSystemTime(start + 3540_000);
    await client.request(commit);
    expect(mints(transport)).toHaveLength(2);
    client.close();
  });

  it('rejects pre-cancellation and closed requests without network', async () => {
    const transport = vi.fn();
    const client = createGitObjectClient(binding, env, transport);
    const controller = new AbortController();
    controller.abort();
    await expect(client.request(commit, controller.signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
    client.close();
    await expect(client.request(commit)).rejects.toMatchObject({ reason: 'closed' });
    expect(transport).not.toHaveBeenCalled();
  });

  it.each(['cancelled', 'closed'] as const)(
    'discards a mint that races a %s request',
    async (reason) => {
      let started!: () => void;
      let finish!: (response: Response) => void;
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
      const client = createGitObjectClient(binding, env, transport);
      const controller = new AbortController();
      const outcome = expect(client.request(commit, controller.signal)).rejects.toMatchObject({
        reason,
      });
      await ready;
      if (reason === 'cancelled') controller.abort();
      else client.close();
      finish(json(token(), 201));
      await outcome;
      expect(transport).toHaveBeenCalledTimes(1);
      const next = createGitObjectClient(binding, env, transport);
      await next.request(commit);
      expect(posts).toBe(2);
      client.close();
      next.close();
    },
  );

  it('invalidates a rejected contents token without invalidating the snapshot scope', async () => {
    let reject = false;
    const transport = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { permissions: Record<string, string> };
        return json(token({ permissions: body.permissions }), 201);
      }
      return reject ? new Response('synthetic-private-provider-body', { status: 401 }) : json({});
    });
    const broad = createInstallationClient(binding, env, transport);
    const narrow = createGitObjectClient(binding, env, transport);
    await broad.request(commit);
    await narrow.request(commit);
    reject = true;
    await expect(narrow.request(commit)).rejects.toMatchObject({
      reason: 'http',
      status: 401,
      message: 'Snapshot request failed: http (401)',
    });
    reject = false;
    await broad.request(commit);
    expect(mints(transport)).toHaveLength(2);
    await narrow.request(commit);
    expect(mints(transport)).toHaveLength(3);
    broad.close();
    narrow.close();
  });
});
