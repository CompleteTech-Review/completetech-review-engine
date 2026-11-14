import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createSnapshotClientInternal } from '../src/snapshot.js';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

// The test seam rewrites only the origin. Native fetch, HTTP streaming and aborts are real.
// This loopback server never uses product credentials or contacts GitHub.
async function fixture(mode: 'success' | 'redirect' | 'oversize' | 'stale' | 'denied') {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const root = await mkdtemp(join(tmpdir(), 'ctr-snapshot-http-'));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const key = join(root, 'synthetic.pem');
  await writeFile(key, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const credential = 'synthetic-private-credential';
  const source = 'hello\n';
  const blob = createHash('sha1')
    .update(`blob ${Buffer.byteLength(source)}\0${source}`)
    .digest('hex');
  const head = 'a'.repeat(40);
  const base = 'b'.repeat(40);
  const requests: { path: string; authorization: string | undefined; body: string }[] = [];
  let pulls = 0;
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += String(chunk);
    const path = request.url!;
    requests.push({ path, authorization: request.headers.authorization, body });
    response.setHeader('Content-Type', 'application/json');
    if (path === '/app/installations/42/access_tokens') {
      response.writeHead(201);
      response.end(
        JSON.stringify({
          token: credential,
          expires_at: new Date(Date.now() + 3600000).toISOString(),
          permissions: { contents: 'read', pull_requests: 'read' },
          repositories: [{ id: 123 }],
        }),
      );
    } else if (mode === 'redirect') {
      response.writeHead(302, { Location: '/must-never-follow' });
      response.end(credential);
    } else if (mode === 'denied') {
      response.writeHead(403);
      response.end(`private repository body ${credential}`);
    } else if (mode === 'oversize') {
      response.write(' '.repeat(1024 * 1024));
      response.write(' '.repeat(1024 * 1024));
      response.end('private overflow');
    } else if (path === '/repos/owner/repo/pulls/7') {
      pulls++;
      response.end(
        JSON.stringify({
          number: 7,
          changed_files: 1,
          base: { repo: { id: 123 }, sha: base },
          head: { sha: mode === 'stale' && pulls === 2 ? 'c'.repeat(40) : head },
        }),
      );
    } else if (path === `/repos/owner/repo/compare/${base}...${head}?per_page=1`) {
      if (request.headers.accept === 'application/vnd.github.diff') {
        response.end(
          'diff --git a/a.txt b/a.txt\nnew file mode 100644\n--- /dev/null\n+++ b/a.txt\n@@ -0,0 +1 @@\n+hello\n',
        );
      } else {
        response.end(
          JSON.stringify({
            base_commit: { sha: base },
            merge_base_commit: { sha: base },
            files: [
              {
                filename: 'a.txt',
                status: 'added',
                sha: blob,
                additions: 1,
                deletions: 0,
                changes: 1,
              },
            ],
          }),
        );
      }
    } else if (path === `/repos/owner/repo/git/blobs/${blob}`) {
      response.end(
        JSON.stringify({
          sha: blob,
          size: Buffer.byteLength(source),
          encoding: 'base64',
          content: Buffer.from(source).toString('base64'),
        }),
      );
    } else {
      response.writeHead(404);
      response.end('unexpected request');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanup.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing loopback address');
  const transport: typeof fetch = (url, init) => {
    const original = new URL(String(url));
    expect(original.origin).toBe('https://api.github.com');
    return fetch(`http://127.0.0.1:${address.port}${original.pathname}${original.search}`, init);
  };
  const client = createSnapshotClientInternal(
    { app: 'review', installationId: 42, repositoryId: 123, owner: 'owner', repo: 'repo' },
    {
      CTR_REVIEW_APP_CLIENT_ID: 'Iv1.synthetic',
      CTR_REVIEW_APP_PRIVATE_KEY_PATH: key,
    },
    transport,
  );
  cleanup.push(async () => client.close());
  return { client, requests, credential, pair, request: { pullNumber: 7, expectedHeadSha: head } };
}

it('captures pinned full text over real loopback HTTP and reuses only the scoped token', async () => {
  const f = await fixture('success');
  for (let i = 0; i < 2; i++) {
    const snapshot = await f.client.capture(f.request);
    expect(snapshot.files[0]?.content).toBe('hello\n');
    expect(JSON.stringify(snapshot)).not.toContain(f.credential);
  }
  const [mint, ...reads] = f.requests;
  expect(f.requests).toHaveLength(11);
  expect(mint!.path).toBe('/app/installations/42/access_tokens');
  expect(JSON.parse(mint!.body)).toEqual({
    repository_ids: [123],
    permissions: { contents: 'read', pull_requests: 'read' },
  });
  const jwt = mint!.authorization!.slice(7).split('.');
  expect(
    verify(
      'RSA-SHA256',
      Buffer.from(`${jwt[0]}.${jwt[1]}`),
      f.pair.publicKey,
      Buffer.from(jwt[2]!, 'base64url'),
    ),
  ).toBe(true);
  expect(reads.every((read) => read.authorization === `Bearer ${f.credential}`)).toBe(true);
});

it.each(['redirect', 'oversize', 'stale', 'denied'] as const)(
  'rejects real HTTP %s without exposing private response bytes',
  async (mode) => {
    const f = await fixture(mode);
    const error: unknown = await f.client.capture(f.request).catch((error) => error);
    expect(error).toMatchObject({
      reason: { redirect: 'http', oversize: 'response', stale: 'stale', denied: 'http' }[mode],
    });
    expect(String(error)).not.toContain(f.credential);
    expect(String(error)).not.toContain('private');
    expect(f.requests.some((request) => request.path === '/must-never-follow')).toBe(false);
    expect(f.requests).toHaveLength(mode === 'stale' ? 6 : 2);
  },
);
