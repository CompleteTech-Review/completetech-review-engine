import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createAdmissionCaptureClientInternal,
  type AdmissionBinding,
} from '../src/admission-capture.js';
import { SnapshotError } from '../src/snapshot.js';

const reviewKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
const plannerKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
const headSha = 'a'.repeat(40);
const baseSha = 'b'.repeat(40);
const text = 'export const answer = 42;\n';
const sha = createHash('sha1')
  .update(`blob ${Buffer.byteLength(text)}\0`)
  .update(text)
  .digest('hex');
const request = { pullNumber: 7, expectedHeadSha: headSha };
const binding: AdmissionBinding = {
  app: 'review',
  installationId: 11,
  repositoryId: 23,
  owner: 'example',
  repo: 'repo',
  githubAppId: 31,
};
let directory: string;
let environment: NodeJS.ProcessEnv;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ctr-admission-capture-'));
  const reviewPath = join(directory, 'review.pem');
  const plannerPath = join(directory, 'planner.pem');
  await writeFile(reviewPath, reviewKey.privateKey.export({ format: 'pem', type: 'pkcs8' }), {
    mode: 0o600,
  });
  await writeFile(plannerPath, plannerKey.privateKey.export({ format: 'pem', type: 'pkcs8' }), {
    mode: 0o600,
  });
  environment = {
    CTR_REVIEW_APP_CLIENT_ID: 'Iv1.review',
    CTR_REVIEW_APP_PRIVATE_KEY_PATH: reviewPath,
    CTR_PLANNER_APP_CLIENT_ID: 'Iv1.planner',
    CTR_PLANNER_APP_PRIVATE_KEY_PATH: plannerPath,
  };
});
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

function pull() {
  return {
    number: 7,
    title: 'Actual GitHub title',
    user: { login: 'dependabot[bot]' },
    state: 'open',
    merged: false,
    draft: false,
    changed_files: 1,
    base: { sha: baseSha, ref: 'main', repo: { id: 23 } },
    head: { sha: headSha, ref: 'feature/real-source' },
  };
}
type FixtureOptions = {
  appId?: number;
  app?: 'review' | 'planner';
  changePull?: (value: ReturnType<typeof pull>, count: number) => unknown;
  hook?: (url: URL, init: RequestInit) => Promise<Response | undefined>;
  env?: NodeJS.ProcessEnv;
};
function fixture(options: FixtureOptions = {}) {
  const app = options.app ?? 'review';
  let pulls = 0;
  const token = `ghs_SYNTHETIC_${app}_TOKEN_123456789012345`;
  const calls: string[] = [];
  const transport = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(`${init?.method} ${url.pathname}${url.search}`);
    expect(url.origin).toBe('https://api.github.com');
    expect(init?.redirect).toBe('manual');
    const headers = new Headers(init?.headers);
    expect(headers.get('user-agent')).toBe('ctr-pr-snapshot');
    expect(headers.get('x-github-api-version')).toBe('2026-03-10');
    if (url.pathname === '/app' || url.pathname.endsWith('/access_tokens')) {
      const [header, payload, signature] = headers.get('authorization')!.slice(7).split('.');
      expect(JSON.parse(Buffer.from(payload!, 'base64url').toString())).toMatchObject({
        iss: `Iv1.${app}`,
      });
      expect(
        verify(
          'RSA-SHA256',
          Buffer.from(`${header}.${payload}`),
          (app === 'review' ? reviewKey : plannerKey).publicKey,
          Buffer.from(signature!, 'base64url'),
        ),
      ).toBe(true);
    } else expect(headers.get('authorization')).toBe(`Bearer ${token}`);
    const hooked = await options.hook?.(url, init!);
    if (hooked) return hooked;
    if (url.pathname === '/app') return Response.json({ id: options.appId ?? 31 });
    if (url.pathname.endsWith('/access_tokens')) {
      expect(init?.method).toBe('POST');
      expect(JSON.parse(String(init?.body))).toEqual({
        repository_ids: [23],
        permissions: { contents: 'read', pull_requests: 'read' },
      });
      return Response.json(
        {
          token,
          expires_at: new Date(Date.now() + 3600000).toISOString(),
          permissions: { contents: 'read', pull_requests: 'read', metadata: 'read' },
          repositories: [{ id: 23 }],
        },
        { status: 201 },
      );
    }
    if (url.pathname === '/repos/example/repo/pulls/7') {
      const value = pull();
      return Response.json(options.changePull?.(value, ++pulls) ?? value);
    }
    if (url.pathname.includes('/compare/')) {
      if (headers.get('accept') === 'application/vnd.github.diff')
        return new Response(
          `diff --git a/main.ts b/main.ts\n--- /dev/null\n+++ b/main.ts\n@@ -0,0 +1 @@\n+${text}`,
        );
      return Response.json({
        base_commit: { sha: baseSha },
        merge_base_commit: { sha: baseSha },
        files: [
          { filename: 'main.ts', status: 'added', sha, additions: 1, deletions: 0, changes: 1 },
        ],
      });
    }
    if (url.pathname === `/repos/example/repo/git/blobs/${sha}`)
      return Response.json({
        sha,
        size: Buffer.byteLength(text),
        encoding: 'base64',
        content: Buffer.from(text).toString('base64'),
      });
    throw new Error('SYNTHETIC_PRIVATE_BODY');
  });
  const client = createAdmissionCaptureClientInternal(
    { ...binding, app },
    options.env ?? environment,
    transport,
  );
  return { client, calls, transport };
}

describe('admission capture', () => {
  it.each([
    'feature/\u00a0space',
    'feature/\u2028line',
    'feature/\u2029paragraph',
    '\u00a0',
    '\u2028',
    '\u2029',
    'feature/\u0085control',
    'feature/-component',
    '@',
    'feature/HEAD',
  ])('preserves reference %j that native Git accepts', async (ref) => {
    const native = spawnSync('git', ['check-ref-format', '--branch', ref], {
      cwd: directory,
      encoding: 'utf8',
      timeout: 5000,
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CEILING_DIRECTORIES: directory,
      },
    });
    expect(native.error).toBeUndefined();
    expect(native.status).toBe(0);
    const { client } = fixture({
      changePull: (value) => ({
        ...value,
        base: { ...value.base, ref },
        head: { ...value.head, ref },
      }),
    });
    try {
      const captured = await client.capture(request);
      expect(captured.pullRequest.baseRef).toBe(ref);
      expect(captured.pullRequest.headRef).toBe(ref);
    } finally {
      client.close();
    }
  });

  it.each([
    '',
    'HEAD',
    '-leading',
    'bad space',
    'bad\tref',
    'bad\nref',
    'bad\x1fref',
    'bad\x7fref',
    'bad~ref',
    'bad^ref',
    'bad:ref',
    'bad?ref',
    'bad*ref',
    'bad[ref',
    'bad\\ref',
    '..',
    'bad..ref',
    '.hidden',
    'part/.hidden',
    'part/ref.lock',
    '/leading',
    'trailing/',
    'double//slash',
    'trailing.',
    '@{bad',
    '@{-1}',
  ])('rejects reference %j that native Git rejects', async (ref) => {
    const native = spawnSync('git', ['check-ref-format', '--branch', ref], {
      cwd: directory,
      encoding: 'utf8',
      timeout: 5000,
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CEILING_DIRECTORIES: directory,
      },
    });
    expect(native.error).toBeUndefined();
    expect(native.status).not.toBe(0);
    const { client } = fixture({
      changePull: (value) => ({ ...value, head: { ...value.head, ref } }),
    });
    try {
      await expect(client.capture(request)).rejects.toMatchObject({ reason: 'response' });
    } finally {
      client.close();
    }
  });

  it.each(['review', 'planner'] as const)(
    'verifies %s App before minting and captures real immutable source and metadata',
    async (app) => {
      const { client, calls } = fixture({ app });
      const result = await client.capture(request);
      expect(calls[0]).toBe('GET /app');
      // The metadata and snapshot paths hold the identical repository-scoped
      // contents/pull_requests binding, so they share one cached installation token.
      expect(calls.filter((entry) => entry.endsWith('/access_tokens'))).toHaveLength(1);
      expect(result.pullRequest).toEqual({
        title: 'Actual GitHub title',
        authorLogin: 'dependabot[bot]',
        baseRef: 'main',
        headRef: 'feature/real-source',
        state: 'open',
      });
      expect(result.snapshot.files[0]?.content).toBe(text);
      expect(result.snapshot.headSha).toBe(headSha);
      expect(Object.isFrozen(result)).toBe(true);
      expect(Object.isFrozen(result.pullRequest)).toBe(true);
      expect(Object.isFrozen(result.snapshot.files[0])).toBe(true);
      expect(JSON.stringify(result)).not.toContain('ghs_SYNTHETIC');
      client.close();
    },
  );

  it('rejects a different credential-owning App before installation token creation', async () => {
    const { client, calls } = fixture({ appId: 99 });
    await expect(client.capture(request)).rejects.toMatchObject({ reason: 'configuration' });
    expect(calls).toEqual(['GET /app']);
    client.close();
  });

  it('does not use another App or ambient token configuration as fallback', async () => {
    const { client, calls } = fixture({
      app: 'planner',
      env: {
        CTR_REVIEW_APP_CLIENT_ID: environment.CTR_REVIEW_APP_CLIENT_ID,
        CTR_REVIEW_APP_PRIVATE_KEY_PATH: environment.CTR_REVIEW_APP_PRIVATE_KEY_PATH,
        GH_TOKEN: 'SYNTHETIC_AMBIENT',
        GITHUB_TOKEN: 'SYNTHETIC_AMBIENT',
      },
    });
    await expect(client.capture(request)).rejects.toBeInstanceOf(SnapshotError);
    expect(calls).toEqual([]);
    client.close();
  });

  it.each([
    ['missing draft', (value: ReturnType<typeof pull>) => ({ ...value, draft: undefined })],
    ['malformed draft', (value: ReturnType<typeof pull>) => ({ ...value, draft: 'false' })],
    ['missing title', (value: ReturnType<typeof pull>) => ({ ...value, title: undefined })],
    ['blank title', (value: ReturnType<typeof pull>) => ({ ...value, title: '  ' })],
    [
      'oversized title',
      (value: ReturnType<typeof pull>) => ({ ...value, title: 'é'.repeat(2049) }),
    ],
    ['missing author', (value: ReturnType<typeof pull>) => ({ ...value, user: null })],
    [
      'invalid author',
      (value: ReturnType<typeof pull>) => ({ ...value, user: { login: 'name\nsecret' } }),
    ],
    [
      'missing base ref',
      (value: ReturnType<typeof pull>) => ({ ...value, base: { ...value.base, ref: undefined } }),
    ],
    [
      'invalid ref',
      (value: ReturnType<typeof pull>) => ({
        ...value,
        head: { ...value.head, ref: 'bad..branch' },
      }),
    ],
    [
      'wrong repository',
      (value: ReturnType<typeof pull>) => ({ ...value, base: { ...value.base, repo: { id: 99 } } }),
    ],
    ['wrong PR number', (value: ReturnType<typeof pull>) => ({ ...value, number: 99 })],
  ] as const)('rejects malformed authoritative metadata: %s', async (_name, change) => {
    const { client, calls } = fixture({ changePull: change });
    await expect(client.capture(request)).rejects.toMatchObject({ reason: 'response' });
    expect(calls.some((entry) => entry.includes('/compare/'))).toBe(false);
    client.close();
  });

  it('declines a live draft before fetching review content', async () => {
    const { client, calls } = fixture({ changePull: (value) => ({ ...value, draft: true }) });
    await expect(client.capture(request)).rejects.toMatchObject({ reason: 'stale' });
    expect(calls.filter((call) => call.endsWith('/pulls/7'))).toHaveLength(1);
    expect(calls.some((call) => call.includes('/compare/'))).toBe(false);
    client.close();
  });

  it('keeps planner capture independent of review readiness', async () => {
    const { client } = fixture({
      app: 'planner',
      changePull: (value) => ({ ...value, draft: true }),
    });
    expect((await client.capture(request)).snapshot.headSha).toBe(headSha);
    client.close();
  });

  it.each(['closed', 'merged'] as const)('does not admit %s PR state', async (state) => {
    const { client } = fixture({
      changePull: (value) =>
        state === 'closed' ? { ...value, state: 'closed' } : { ...value, merged: true },
    });
    await expect(client.capture(request)).rejects.toMatchObject({ reason: 'stale' });
    client.close();
  });

  it.each(['head', 'base', 'ref', 'count', 'closed', 'draft'] as const)(
    'rejects a final authoritative %s change',
    async (change) => {
      const { client } = fixture({
        changePull: (value, count) => {
          if (count !== 4) return value;
          if (change === 'head') return { ...value, head: { ...value.head, sha: 'e'.repeat(40) } };
          if (change === 'base') return { ...value, base: { ...value.base, sha: 'e'.repeat(40) } };
          if (change === 'ref') return { ...value, head: { ...value.head, ref: 'other' } };
          if (change === 'draft') return { ...value, draft: true };
          if (change === 'count') return { ...value, changed_files: 0 };
          return { ...value, state: 'closed' };
        },
      });
      await expect(client.capture(request)).rejects.toMatchObject({ reason: 'stale' });
      client.close();
    },
  );

  it('uses the latest genuine title without inventing capture metadata', async () => {
    const { client } = fixture({
      changePull: (value, count) => (count === 4 ? { ...value, title: 'Updated title' } : value),
    });
    expect((await client.capture(request)).pullRequest.title).toBe('Updated title');
    client.close();
  });

  it('rejects stale input before comparison acquisition', async () => {
    const { client, calls } = fixture();
    await expect(
      client.capture({ ...request, expectedHeadSha: 'e'.repeat(40) }),
    ).rejects.toMatchObject({ reason: 'stale' });
    expect(calls.some((entry) => entry.includes('/compare/'))).toBe(false);
    client.close();
  });

  it('checks cancellation before any network request', async () => {
    const { client, calls } = fixture();
    await expect(client.capture(request, AbortSignal.abort())).rejects.toMatchObject({
      reason: 'cancelled',
    });
    expect(calls).toEqual([]);
    client.close();
  });

  it('snapshots request identity before asynchronous App verification', async () => {
    const mutable = { ...request };
    const { client, calls } = fixture({
      hook: async (url) => {
        if (url.pathname === '/app') {
          mutable.pullNumber = 99;
          mutable.expectedHeadSha = 'e'.repeat(40);
        }
        return undefined;
      },
    });
    const result = await client.capture(mutable);
    expect(result.snapshot.pullNumber).toBe(7);
    expect(result.snapshot.headSha).toBe(headSha);
    expect(calls.some((entry) => entry.endsWith('/pulls/99'))).toBe(false);
    client.close();
  });

  it('bounds the whole admission acquisition despite individually timely requests', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const starts: (() => void)[] = [];
    const started = Array.from(
      { length: 5 },
      () =>
        new Promise<void>((resolve) => {
          starts.push(resolve);
        }),
    );
    let count = 0;
    const { client } = fixture({
      hook: async (_url, init) => {
        starts[count++]?.();
        await new Promise<void>((resolve, reject) => {
          const cancel = () => {
            clearTimeout(timer);
            reject(new Error('SYNTHETIC_PRIVATE_ABORT'));
          };
          const timer = setTimeout(() => {
            init.signal!.removeEventListener('abort', cancel);
            resolve();
          }, 9000);
          init.signal!.addEventListener('abort', cancel, { once: true });
        });
        return undefined;
      },
    });
    try {
      const pending = client.capture(request);
      const rejected = expect(pending).rejects.toMatchObject({ reason: 'timeout' });
      for (let index = 0; index < 5; index++) {
        await started[index];
        await vi.advanceTimersByTimeAsync(9000);
      }
      await rejected;
      expect(count).toBe(5);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      client.close();
      vi.useRealTimers();
    }
  });

  it('cannot return successful admission metadata after final-read cancellation', async () => {
    const controller = new AbortController();
    const { client } = fixture({
      changePull: (value, count) => {
        if (count === 4) controller.abort();
        return value;
      },
    });
    await expect(client.capture(request, controller.signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
    client.close();
  });

  it('limits concurrency and closing aborts the owned App verification request', async () => {
    let started!: () => void;
    const waiting = new Promise<void>((resolve) => {
      started = resolve;
    });
    const { client } = fixture({
      hook: async (url, init) => {
        if (url.pathname !== '/app') return undefined;
        started();
        return await new Promise<Response>((_resolve, reject) => {
          init.signal!.addEventListener('abort', () => reject(new Error('PRIVATE_FAILURE')), {
            once: true,
          });
        });
      },
    });
    const pending = client.capture(request);
    const rejection = expect(pending).rejects.toMatchObject({ reason: 'closed' });
    await waiting;
    await expect(client.capture(request)).rejects.toMatchObject({ reason: 'busy' });
    client.close();
    await rejection;
    await expect(client.capture(request)).rejects.toMatchObject({ reason: 'closed' });
  });

  it('redacts arbitrary transport failures and raw responses', async () => {
    const { client } = fixture({
      hook: async () => {
        throw new Error('PRIVATE_FAILURE');
      },
    });
    await expect(client.capture(request)).rejects.toMatchObject({
      message: 'Pull request snapshot failed: transport',
    });
    client.close();
  });

  it('validates App binding and request identity synchronously without transport', async () => {
    expect(() =>
      createAdmissionCaptureClientInternal({ ...binding, githubAppId: 0 }, environment),
    ).toThrow(SnapshotError);
    const { client, calls } = fixture();
    for (const input of [
      { ...request, pullNumber: 0 },
      { ...request, expectedHeadSha: 'main' },
    ])
      await expect(client.capture(input)).rejects.toMatchObject({ reason: 'configuration' });
    expect(calls).toEqual([]);
    client.close();
  });
});
