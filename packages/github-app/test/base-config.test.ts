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
  };
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const token = () => ({
  token: 'synthetic-token',
  expires_at: new Date(Date.now() + 3600000).toISOString(),
  permissions: { contents: 'read', pull_requests: 'read' },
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
function setup(value: unknown, status = 200) {
  const transport = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    if (init?.method === 'POST') return json(token(), 201);
    expect(String(url)).toBe(
      `https://api.github.com/repos/owner/repo/contents/${path}?ref=${baseSha}`,
    );
    expect(String(url)).not.toContain(headSha);
    expect(init?.redirect).toBe('manual');
    return json(value, status);
  });
  return { client: createBaseConfigClientInternal(binding, env, transport), transport };
}
describe('pinned base configuration', () => {
  it.each([
    ['addition', undefined, file(Buffer.from('malicious: true\n'))],
    ['deletion', file(), undefined],
    ['rename', file(), undefined],
    ['modification', file(), file(Buffer.from('malicious: true\n'))],
  ])('uses the pinned base for a head %s', async (_change, base, head) => {
    const revisions = new Map([
      [baseSha, base],
      [headSha, head],
    ]);
    const transport = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST') return json(token(), 201);
      const ref = new URL(String(url)).searchParams.get('ref');
      expect(ref).toBe(baseSha);
      const entry = revisions.get(ref!);
      return entry ? json(entry) : json({}, 404);
    });
    const client = createBaseConfigClientInternal(binding, env, transport);
    if (base) {
      expect(await client.read(request)).toMatchObject({
        baseSha,
        blobSha: base.sha,
        content: 'enabled: true\n',
      });
    } else {
      await expect(client.read(request)).rejects.toMatchObject({ reason: 'http', status: 404 });
    }
    expect(transport).toHaveBeenCalledTimes(2);
  });
  it('retains an older pinned base rather than following a moved branch', async () => {
    const entry = file();
    const { client } = setup(entry);
    expect(await client.read(request)).toMatchObject({ baseSha, blobSha: entry.sha });
  });
  it('fails on missing base configuration without consulting head or branch', async () => {
    const { client, transport } = setup({}, 404);
    await expect(client.read(request)).rejects.toMatchObject({ reason: 'http', status: 404 });
    expect(transport).toHaveBeenCalledTimes(2);
  });
  it.each([
    { ...file(), type: 'symlink' },
    { ...file(), path: 'other' },
    { ...file(), sha: headSha },
    { ...file(), encoding: 'none' },
    { ...file(), content: '!!!!' },
    { ...file(), size: 999999 },
    file(Buffer.from([0xff])),
    file(Buffer.from([0])),
  ])('rejects unsupported or corrupt representations', async (entry) => {
    const { client } = setup(entry);
    await expect(client.read(request)).rejects.toMatchObject({ reason: 'response' });
  });
  it('rejects mutable or malformed refs before any request', async () => {
    const { client, transport } = setup(file());
    await expect(client.read({ ...request, baseSha: 'main' })).rejects.toMatchObject({
      reason: 'configuration',
    });
    expect(transport).not.toHaveBeenCalled();
  });
  it('fails redirects and cancellation without a fallback', async () => {
    const { client, transport } = setup({}, 302);
    await expect(client.read(request)).rejects.toMatchObject({ reason: 'http', status: 302 });
    const abort = new AbortController();
    abort.abort();
    await expect(client.read(request, abort.signal)).rejects.toMatchObject({ reason: 'cancelled' });
    expect(transport).toHaveBeenCalledTimes(2);
  });
});
