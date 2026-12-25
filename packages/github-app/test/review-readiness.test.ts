import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AdmissionBinding } from '../src/admission-capture.js';
import { readReviewReadinessInternal } from '../src/review-readiness.js';

const binding: AdmissionBinding = {
  app: 'review',
  installationId: 11,
  repositoryId: 23,
  owner: 'example',
  repo: 'repo',
  githubAppId: 31,
};
const headSha = 'a'.repeat(40);
let directory: string;
let environment: NodeJS.ProcessEnv;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ctr-review-readiness-'));
  const keyPath = join(directory, 'review.pem');
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 });
  await writeFile(keyPath, key.privateKey.export({ format: 'pem', type: 'pkcs8' }), {
    mode: 0o600,
  });
  environment = {
    CTR_REVIEW_APP_CLIENT_ID: 'Iv1.review',
    CTR_REVIEW_APP_PRIVATE_KEY_PATH: keyPath,
  };
});
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

function pull() {
  return {
    number: 7,
    state: 'open',
    merged: false,
    draft: false,
    base: { repo: { id: 23 } },
    head: { sha: headSha },
  };
}
function fixture(
  options: {
    appId?: number;
    value?: unknown;
    hook?: (url: URL, init: RequestInit) => Promise<Response | undefined>;
  } = {},
) {
  const calls: string[] = [];
  const transport = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(`${init?.method} ${url.pathname}`);
    expect(url.origin).toBe('https://api.github.com');
    const hooked = await options.hook?.(url, init!);
    if (hooked) return hooked;
    if (url.pathname === '/app') return Response.json({ id: options.appId ?? 31 });
    if (url.pathname === '/app/installations/11/access_tokens') {
      expect(JSON.parse(String(init?.body))).toEqual({
        repository_ids: [23],
        permissions: { contents: 'read', pull_requests: 'read' },
      });
      return Response.json(
        {
          token: 'synthetic-token',
          expires_at: new Date(Date.now() + 3600000).toISOString(),
          permissions: { contents: 'read', pull_requests: 'read', metadata: 'read' },
          repositories: [{ id: 23 }],
        },
        { status: 201 },
      );
    }
    if (url.pathname === '/repos/example/repo/pulls/7')
      return Response.json(options.value ?? pull());
    throw new Error('PRIVATE_FAILURE');
  });
  return {
    calls,
    transport,
    read: (signal?: AbortSignal) =>
      readReviewReadinessInternal(binding, 7, signal, environment, transport),
  };
}

describe('review readiness', () => {
  it.each([false, true])('reads draft=%s without fetching content', async (draft) => {
    const f = fixture({ value: { ...pull(), draft } });
    await expect(f.read()).resolves.toEqual({ draft, headSha });
    expect(f.calls).toEqual([
      'GET /app',
      'POST /app/installations/11/access_tokens',
      'GET /repos/example/repo/pulls/7',
    ]);
  });
  it('rejects a different App before minting a token', async () => {
    const f = fixture({ appId: 99 });
    await expect(f.read()).rejects.toMatchObject({ reason: 'configuration' });
    expect(f.calls).toEqual(['GET /app']);
  });
  it.each([
    { ...binding, app: 'planner' as const },
    { ...binding, githubAppId: 0 },
    { ...binding, installationId: 0 },
    { ...binding, repositoryId: 0 },
  ])('rejects invalid binding without network access', async (input) => {
    const f = fixture();
    await expect(
      readReviewReadinessInternal(input, 7, undefined, environment, f.transport),
    ).rejects.toMatchObject({ reason: 'configuration' });
    expect(f.calls).toEqual([]);
  });
  it.each([0, -1, 1.5])('rejects invalid pull number %s', async (number) => {
    const f = fixture();
    await expect(
      readReviewReadinessInternal(binding, number, undefined, environment, f.transport),
    ).rejects.toMatchObject({ reason: 'configuration' });
    expect(f.calls).toEqual([]);
  });
  it.each([
    { ...pull(), number: 8 },
    { ...pull(), base: { repo: { id: 99 } } },
    { ...pull(), base: null },
    { ...pull(), head: null },
    { ...pull(), draft: undefined },
    { ...pull(), draft: 'false' },
    { ...pull(), state: undefined },
    { ...pull(), merged: undefined },
    { ...pull(), head: { sha: 'A'.repeat(40) } },
    { ...pull(), head: { sha: 'a' } },
  ])('rejects malformed or mismatched metadata', async (value) => {
    await expect(fixture({ value }).read()).rejects.toMatchObject({ reason: 'response' });
  });
  it.each([
    { ...pull(), state: 'closed' },
    { ...pull(), merged: true },
  ])('rejects a closed or merged pull request', async (value) => {
    await expect(fixture({ value }).read()).rejects.toMatchObject({ reason: 'stale' });
  });
  it('honors cancellation before and during transport', async () => {
    const initial = fixture();
    await expect(initial.read(AbortSignal.abort())).rejects.toMatchObject({ reason: 'cancelled' });
    expect(initial.calls).toEqual([]);
    let started!: () => void;
    const waiting = new Promise<void>((resolve) => {
      started = resolve;
    });
    const f = fixture({
      hook: async (_url, init) => {
        started();
        return await new Promise<Response>((_resolve, reject) => {
          init.signal!.addEventListener('abort', () => reject(new Error('PRIVATE_ABORT')), {
            once: true,
          });
        });
      },
    });
    const controller = new AbortController();
    const pending = f.read(controller.signal);
    const rejection = expect(pending).rejects.toMatchObject({ reason: 'cancelled' });
    await waiting;
    controller.abort();
    await rejection;
  });
  it('redacts transport errors', async () => {
    const f = fixture({
      hook: async () => {
        throw new Error('PRIVATE_FAILURE');
      },
    });
    await expect(f.read()).rejects.toMatchObject({
      message: 'Pull request snapshot failed: transport',
    });
  });
});
