import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createBaseConfigClientInternal } from '../src/base-config.js';

const binding = {
  app: 'review' as const,
  installationId: 42,
  repositoryId: 123,
  owner: 'owner',
  repo: 'repo',
};
const baseSha = 'a'.repeat(40);
const headSha = 'b'.repeat(40);
const request = { baseBranch: 'main', baseSha };
const path = '.github/multi-agent-review.yml';
let dir: string;
let env: NodeJS.ProcessEnv;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ctr-config-test-'));
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  });
  await writeFile(join(dir, 'key.pem'), key);
  env = {
    CTR_REVIEW_APP_CLIENT_ID: 'Iv1.review',
    CTR_REVIEW_APP_PRIVATE_KEY_PATH: join(dir, 'key.pem'),
    CTR_PLANNER_APP_CLIENT_ID: 'Iv1.planner',
    CTR_PLANNER_APP_PRIVATE_KEY_PATH: join(dir, 'key.pem'),
  };
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const token = () => ({
  token: 'synthetic-token',
  expires_at: new Date(Date.now() + 3600000).toISOString(),
  permissions: { contents: 'read' },
  repositories: [{ id: 123 }],
});
function file(content: Buffer = Buffer.from('enabled: true\n')) {
  return {
    type: 'file',
    path,
    sha: createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex'),
    size: content.length,
    encoding: 'base64',
    content: content.toString('base64'),
  };
}
const rootSha = 'c'.repeat(40);
const dirSha = 'd'.repeat(40);
function setup(
  base: ReturnType<typeof file> | undefined = file(),
  overrides: Record<string, unknown> = {},
  app: 'review' | 'planner' = 'review',
) {
  const responses: Record<string, unknown> = {
    [`commits/${baseSha}`]: { sha: baseSha, tree: { sha: rootSha } },
    [`trees/${rootSha}`]: {
      sha: rootSha,
      truncated: false,
      tree: [{ path: '.github', mode: '040000', type: 'tree', sha: dirSha }],
    },
    [`trees/${dirSha}`]: {
      sha: dirSha,
      truncated: false,
      tree: base
        ? [{ path: 'multi-agent-review.yml', mode: '100644', type: 'blob', sha: base.sha }]
        : [],
    },
    ...(base ? { [`blobs/${base.sha}`]: base } : {}),
    ...overrides,
  };
  const transport = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    if (init?.method === 'POST') return json(token(), 201);
    const actual = String(url);
    expect(actual).not.toContain(headSha);
    expect(actual).not.toContain('/contents/');
    expect(init?.redirect).toBe('manual');
    const key = actual.replace('https://api.github.com/repos/owner/repo/git/', '');
    expect(key in responses).toBe(true);
    return json(responses[key]);
  });
  return { client: createBaseConfigClientInternal({ ...binding, app }, env, transport), transport };
}
describe('pinned base configuration', () => {
  it.each(['review', 'planner'] as const)(
    'requests contents read only for the exact %s base-policy repository',
    async (app) => {
      const { client, transport } = setup(file(), {}, app);
      await client.read(request);
      const mint = transport.mock.calls.find(([, init]) => init?.method === 'POST');
      expect(JSON.parse(String(mint?.[1]?.body))).toEqual({
        repository_ids: [binding.repositoryId],
        permissions: { contents: 'read' },
      });
      client.close();
    },
  );
  it.each(['addition', 'deletion', 'rename', 'modification'])('ignores a head %s', async () => {
    const entry = file();
    const { client, transport } = setup(entry);
    expect(await client.read(request)).toMatchObject({
      baseSha,
      blobSha: entry.sha,
      content: 'enabled: true\n',
    });
    expect(transport).toHaveBeenCalledTimes(5);
  });
  it('fails on a missing base path without consulting head or branch', async () => {
    const missing = setup(file(), {
      [`trees/${dirSha}`]: { sha: dirSha, truncated: false, tree: [] },
    });
    await expect(missing.client.read(request)).rejects.toMatchObject({ reason: 'response' });
    expect(missing.transport).toHaveBeenCalledTimes(4);
  });
  it('retains an older pinned base rather than following a moved branch', async () => {
    const entry = file();
    const { client } = setup(entry);
    expect(await client.read(request)).toMatchObject({ baseSha, blobSha: entry.sha });
  });
  it.each([
    ['symlink', '120000', 'blob'],
    ['submodule', '160000', 'commit'],
    ['directory', '040000', 'tree'],
    ['executable', '100755', 'blob'],
  ])(
    'rejects %s tree entries, even if Contents would dereference to a valid file',
    async (_label, mode, type) => {
      const entry = file();
      const { client, transport } = setup(entry, {
        [`trees/${dirSha}`]: {
          sha: dirSha,
          truncated: false,
          tree: [{ path: 'multi-agent-review.yml', mode, type, sha: entry.sha }],
        },
      });
      await expect(client.read(request)).rejects.toMatchObject({ reason: 'response' });
      expect(transport).toHaveBeenCalledTimes(4);
    },
  );
  it.each([
    { sha: rootSha, truncated: true, tree: [] },
    { sha: headSha, truncated: false, tree: [] },
    { sha: rootSha, tree: [] },
    {
      sha: rootSha,
      truncated: false,
      tree: [{ path: '.github', mode: '120000', type: 'blob', sha: dirSha }],
    },
    {
      sha: rootSha,
      truncated: false,
      tree: [
        { path: '.github', mode: '040000', type: 'tree', sha: dirSha },
        { path: '.github', mode: '040000', type: 'tree', sha: dirSha },
      ],
    },
  ])('rejects malformed, truncated or unsafe root trees', async (tree) => {
    const { client } = setup(file(), { [`trees/${rootSha}`]: tree });
    await expect(client.read(request)).rejects.toMatchObject({ reason: 'response' });
  });
  it.each([
    { ...file(), sha: headSha },
    { ...file(), encoding: 'none' },
    { ...file(), content: '!!!!' },
    { ...file(), size: 999999 },
    file(Buffer.from([0xff])),
    file(Buffer.from([0])),
  ])('rejects unsupported or corrupt blob representations', async (entry) => {
    const base = file();
    const { client } = setup(base, { [`blobs/${base.sha}`]: entry });
    await expect(client.read(request)).rejects.toMatchObject({ reason: 'response' });
  });
  it('rejects a mismatched commit and mutable refs', async () => {
    const { client, transport } = setup(file(), {
      [`commits/${baseSha}`]: { sha: headSha, tree: { sha: rootSha } },
    });
    await expect(client.read({ ...request, baseSha: 'main' })).rejects.toMatchObject({
      reason: 'configuration',
    });
    expect(transport).not.toHaveBeenCalled();
    await expect(client.read(request)).rejects.toMatchObject({ reason: 'response' });
    expect(transport).toHaveBeenCalledTimes(2);
  });
  it('propagates cancellation before requests', async () => {
    const { client, transport } = setup();
    const abort = new AbortController();
    abort.abort();
    await expect(client.read(request, abort.signal)).rejects.toMatchObject({ reason: 'cancelled' });
    expect(transport).not.toHaveBeenCalled();
  });
});
