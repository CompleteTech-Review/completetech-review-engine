import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createSnapshotClientInternal, SnapshotError } from '../src/snapshot.js';

const baseSha = 'a'.repeat(40);
const headSha = 'b'.repeat(40);
const mergeBaseSha = 'c'.repeat(40);
const gitSha = (content: Buffer | string) => {
  const bytes = Buffer.from(content);
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
};
const blobSha = gitSha('new\n');
const binding = {
  app: 'review' as const,
  installationId: 12,
  repositoryId: 123,
  owner: 'owner',
  repo: 'repo',
};
const input = { pullNumber: 7, expectedHeadSha: headSha };
let directory: string;
let env: NodeJS.ProcessEnv;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ctr-snapshot-test-'));
  const path = join(directory, 'synthetic.pem');
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  await writeFile(path, pair.privateKey.export({ format: 'pem', type: 'pkcs8' }));
  env = { CTR_REVIEW_APP_CLIENT_ID: 'Iv1.synthetic', CTR_REVIEW_APP_PRIVATE_KEY_PATH: path };
});
afterAll(async () => {
  await rm(directory, { recursive: true });
});
afterEach(() => {
  vi.useRealTimers();
});
const pr = () => ({
  number: 7,
  base: { sha: baseSha, repo: { id: 123 } },
  head: { sha: headSha },
  changed_files: 1,
});
const file = () => ({
  filename: 'src/main.ts',
  sha: blobSha,
  status: 'modified',
  additions: 1,
  deletions: 1,
  changes: 2,
  patch: 'discarded',
  raw_url: 'https://untrusted.invalid/raw',
});
const comparison = () => ({
  base_commit: { sha: baseSha },
  merge_base_commit: { sha: mergeBaseSha },
  files: [file()],
});
const diff =
  'diff --git a/src/main.ts b/src/main.ts\n--- a/src/main.ts\n+++ b/src/main.ts\n@@ -1 +1 @@\n-old\n+new\n';
const diffFor = (entries: ReturnType<typeof file>[]) =>
  entries
    .map(
      (entry) =>
        `diff --git a/${entry.filename} b/${entry.filename}\n--- a/${entry.filename}\n+++ b/${entry.filename}\n@@ -1${entry.deletions === 1 ? '' : ',' + entry.deletions} +1${entry.additions === 1 ? '' : ',' + entry.additions} @@\n${'-old\n'.repeat(entry.deletions)}${'+new\n'.repeat(entry.additions)}`,
    )
    .join('');
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
function fixture(
  options: {
    initial?: unknown;
    final?: unknown;
    compare?: unknown;
    diff?: unknown;
    blob?: unknown;
    intercept?: (url: string, init: RequestInit | undefined) => Promise<Response | undefined>;
  } = {},
) {
  let pulls = 0;
  const transport = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const address = String(url);
    const intercepted = await options.intercept?.(address, init);
    if (intercepted) return intercepted;
    if (address.endsWith('/access_tokens'))
      return json(
        {
          token: 'ghs_syntheticSnapshotToken1234567890',
          expires_at: new Date(Date.now() + 3600000).toISOString(),
          permissions: { contents: 'read', pull_requests: 'read', metadata: 'read' },
          repositories: [{ id: 123, name: 'repo', full_name: 'owner/repo' }],
          repository_selection: 'selected',
        },
        201,
      );
    if (address.endsWith('/pulls/7'))
      return json(pulls++ === 0 ? (options.initial ?? pr()) : (options.final ?? pr()));
    if (address.includes('/git/blobs/'))
      return json(
        options.blob ?? {
          sha: address.split('/').at(-1),
          encoding: 'base64',
          size: 4,
          content: Buffer.from('new\n').toString('base64'),
        },
      );
    if (address.includes('/compare/')) {
      if (new Headers(init?.headers).get('accept')?.includes('diff')) {
        const content =
          options.diff ??
          diffFor(
            (options.compare as ReturnType<typeof comparison> | undefined)?.files ??
              comparison().files,
          );
        return new Response(typeof content === 'string' ? content : JSON.stringify(content));
      }
      return json(options.compare ?? comparison());
    }
    throw new Error('Unexpected destination with SECRET');
  });
  return { transport, client: createSnapshotClientInternal(binding, env, transport) };
}

describe('immutable expected-head pull request capture', () => {
  it('executes privately scoped token to pinned comparison and returns only canonical frozen content', async () => {
    const { client, transport } = fixture();
    const snapshot = await client.capture(input);
    expect(snapshot).toEqual({
      schemaVersion: 1,
      ...binding,
      pullNumber: 7,
      headSha,
      baseSha,
      mergeBaseSha,
      files: [
        {
          filename: 'src/main.ts',
          status: 'modified',
          sha: blobSha,
          additions: 1,
          deletions: 1,
          changes: 2,
          content: 'new\n',
        },
      ],
      diff,
      contentHash: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    const { contentHash, ...content } = snapshot;
    expect(contentHash).toBe(createHash('sha256').update(JSON.stringify(content)).digest('hex'));
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.files)).toBe(true);
    expect(Object.isFrozen(snapshot.files[0])).toBe(true);
    expect(JSON.stringify(snapshot)).not.toMatch(/ghs_|patch|raw_url|SECRET/);
    expect(transport.mock.calls.map(([url]) => String(url))).toEqual([
      'https://api.github.com/app/installations/12/access_tokens',
      'https://api.github.com/repos/owner/repo/pulls/7',
      `https://api.github.com/repos/owner/repo/compare/${baseSha}...${headSha}?per_page=1`,
      `https://api.github.com/repos/owner/repo/compare/${baseSha}...${headSha}?per_page=1`,
      `https://api.github.com/repos/owner/repo/git/blobs/${blobSha}`,
      'https://api.github.com/repos/owner/repo/pulls/7',
    ]);
    client.close();
  });
  it('keeps hash stable across capture and equivalent file order, and binds content changes', async () => {
    const other = { ...file(), filename: 'README.md' };
    const metadata = { ...pr(), changed_files: 2 };
    const first = fixture({
      initial: metadata,
      final: metadata,
      compare: { ...comparison(), files: [file(), other] },
      diff: diffFor([file(), other]),
    });
    const second = fixture({
      initial: metadata,
      final: metadata,
      compare: { ...comparison(), files: [other, file()] },
      diff: diffFor([file(), other]),
    });
    const one = await first.client.capture(input);
    expect((await second.client.capture(input)).contentHash).toBe(one.contentHash);
    expect(one.files.map((entry) => entry.filename)).toEqual(['README.md', 'src/main.ts']);
    const changed = fixture({
      initial: metadata,
      final: metadata,
      compare: { ...comparison(), files: [file(), other] },
      diff: diffFor([other, file()]),
    });
    expect((await changed.client.capture(input)).contentHash).not.toBe(one.contentHash);
    first.client.close();
    second.client.close();
    changed.client.close();
  });
  it.each([
    { pullNumber: 0, expectedHeadSha: headSha },
    { pullNumber: 7.1, expectedHeadSha: headSha },
    { pullNumber: 7, expectedHeadSha: 'B'.repeat(40) },
    { pullNumber: 7, expectedHeadSha: 'short' },
  ])('rejects invalid expected identity without network (%j)', async (request) => {
    const { client, transport } = fixture();
    await expect(client.capture(request)).rejects.toMatchObject({ reason: 'configuration' });
    expect(transport).not.toHaveBeenCalled();
    client.close();
  });
  it.each([
    ['ASCII', ''],
    ['CRLF', '\r'],
    ['U+2028', '\u2028'],
    ['U+2029', '\u2029'],
  ])('captures native Git diff with %s function context', async (_label, suffix) => {
    const root = await mkdtemp(join(directory, 'native-git-'));
    const filename = 'main.js';
    const source = `function hi() {${suffix}\n${Array.from({ length: 10 }, (_, index) => `  const x${index} = ${index};\n`).join('')}}\n`;
    const updated = source.replace('x6 = 6', 'x6 = 7');
    const git = (args: string[]) =>
      spawnSync('git', args, {
        cwd: root,
        encoding: 'utf8',
        timeout: 5000,
        env: {
          PATH: process.env.PATH,
          LANG: 'C.UTF-8',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_ATTR_NOSYSTEM: '1',
        },
      });
    try {
      expect(git(['init', '--quiet', '--template=']).status).toBe(0);
      await writeFile(join(root, filename), source);
      expect(git(['-c', 'core.autocrlf=false', 'add', '--', filename]).status).toBe(0);
      await writeFile(join(root, filename), updated);
      const native = git([
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--no-color',
        '--src-prefix=a/',
        '--dst-prefix=b/',
        '--',
        filename,
      ]);
      expect(native.status).toBe(0);
      const header = native.stdout.split('\n').find((line) => line.startsWith('@@'));
      expect(header).toContain('function hi() {');
      if (suffix === '\u2028' || suffix === '\u2029') expect(header).toContain(suffix);
      const sha = gitSha(updated);
      const { client } = fixture({
        compare: { ...comparison(), files: [{ ...file(), filename, sha }] },
        diff: native.stdout,
        blob: {
          sha,
          encoding: 'base64',
          size: Buffer.byteLength(updated),
          content: Buffer.from(updated).toString('base64'),
        },
      });
      try {
        const captured = await client.capture(input);
        expect(captured.diff).toBe(native.stdout);
        expect(captured.files[0]?.content).toBe(updated);
      } finally {
        client.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it('reports invalid trusted binding through the public safe error class', () => {
    expect(() => createSnapshotClientInternal({ ...binding, repositoryId: -1 }, env)).toThrow(
      SnapshotError,
    );
    expect(() => createSnapshotClientInternal({ ...binding, repositoryId: -1 }, env)).toThrow(
      'configuration',
    );
  });
  it('rejects initial stale head before comparison requests', async () => {
    const { client, transport } = fixture({ initial: { ...pr(), head: { sha: 'e'.repeat(40) } } });
    await expect(client.capture(input)).rejects.toMatchObject({ reason: 'stale' });
    expect(transport).toHaveBeenCalledTimes(2);
    client.close();
  });
  it.each([
    { ...pr(), base: { sha: baseSha, repo: { id: 999 } } },
    { ...pr(), number: 8 },
    { ...pr(), base: { sha: 'bad', repo: { id: 123 } } },
    { ...pr(), changed_files: 301 },
    { ...pr(), changed_files: -1 },
  ])('rejects inconsistent or unsupported PR metadata (%j)', async (initial) => {
    const { client } = fixture({ initial });
    await expect(client.capture(input)).rejects.toMatchObject({ reason: 'response' });
    client.close();
  });
  it.each([
    { ...pr(), base: { sha: 'e'.repeat(40), repo: { id: 123 } } },
    { ...pr(), head: { sha: 'e'.repeat(40) } },
    { ...pr(), changed_files: 2 },
  ])('fails if PR identity changes during bounded capture (%j)', async (final) => {
    const { client } = fixture({ final });
    await expect(client.capture(input)).rejects.toMatchObject({ reason: 'stale' });
    client.close();
  });
  it.each([
    { ...comparison(), base_commit: { sha: 'e'.repeat(40) } },
    { ...comparison(), merge_base_commit: { sha: 'bad' } },
    { ...comparison(), files: [] },
    { ...comparison(), files: [file(), file()] },
    { ...comparison(), files: [{ ...file(), filename: '' }] },
    { ...comparison(), files: [{ ...file(), filename: '/absolute.ts' }] },
    { ...comparison(), files: [{ ...file(), filename: '../outside.ts' }] },
    { ...comparison(), files: [{ ...file(), filename: 'src/../outside.ts' }] },
    { ...comparison(), files: [{ ...file(), filename: 'src/./file.ts' }] },
    { ...comparison(), files: [{ ...file(), filename: 'src//file.ts' }] },
    { ...comparison(), files: [{ ...file(), filename: 'src/file.ts/' }] },
    { ...comparison(), files: [{ ...file(), filename: 'src\\file.ts' }] },
    { ...comparison(), files: [{ ...file(), filename: 'bad\nfile.ts' }] },
    { ...comparison(), files: [{ ...file(), filename: 'bad\ud800.ts' }] },
    { ...comparison(), files: [{ ...file(), filename: 'bad\0file' }] },
    { ...comparison(), files: [{ ...file(), filename: 'é'.repeat(2049) }] },
    { ...comparison(), files: [{ ...file(), status: 'mystery' }] },
    { ...comparison(), files: [{ ...file(), sha: 'bad' }] },
    { ...comparison(), files: [{ ...file(), additions: -1 }] },
    { ...comparison(), files: [{ ...file(), changes: 4 }] },
    { ...comparison(), files: [{ ...file(), status: 'renamed' }] },
  ])('rejects incomplete or malformed comparison (%j)', async (compare) => {
    const { client } = fixture({ compare });
    await expect(client.capture(input)).rejects.toMatchObject({ reason: 'response' });
    client.close();
  });
  it('retains a safe rename source as inert bounded metadata', async () => {
    const { client } = fixture({
      compare: {
        ...comparison(),
        files: [{ ...file(), status: 'renamed', previous_filename: 'old.ts' }],
      },
    });
    expect((await client.capture(input)).files[0]?.previousFilename).toBe('old.ts');
    client.close();
  });
  it('accepts the documented 300-file boundary without truncating metadata', async () => {
    const metadata = { ...pr(), changed_files: 300 };
    const entries = Array.from({ length: 300 }, (_, index) => ({
      ...file(),
      filename: `src/file-${index}.ts`,
    }));
    const { client } = fixture({
      initial: metadata,
      final: metadata,
      compare: { ...comparison(), files: entries },
    });
    expect((await client.capture(input)).files).toHaveLength(300);
    client.close();
  });
  it('rejects duplicate file names even when metadata count matches', async () => {
    const metadata = { ...pr(), changed_files: 2 };
    const { client } = fixture({
      initial: metadata,
      final: metadata,
      compare: { ...comparison(), files: [file(), file()] },
    });
    await expect(client.capture(input)).rejects.toMatchObject({ reason: 'response' });
    client.close();
  });
  it('supports an empty immutable comparison without inventing a diff', async () => {
    const metadata = { ...pr(), changed_files: 0 };
    const { client } = fixture({
      initial: metadata,
      final: metadata,
      compare: { ...comparison(), files: [] },
      diff: '',
    });
    const result = await client.capture(input);
    expect(result.files).toEqual([]);
    expect(result.diff).toBe('');
    client.close();
  });
  it.each(['', 'é'.repeat(1024 * 1024 + 1)])(
    'rejects missing or oversized changed-file diff (%#.0s)',
    async (content) => {
      const { client } = fixture({ diff: content });
      await expect(client.capture(input)).rejects.toMatchObject({ reason: 'response' });
      client.close();
    },
  );
  it.each([
    '{"message":"not a diff"}\n',
    diff.replace('+new\n', ''),
    diff.replace('@@ -1 +1 @@', '@@ -1,2 +1 @@'),
    diff + '+unaccounted\n',
    diff.slice(0, -1),
    'diff --git a/src/main.ts b/src/main.ts\nBinary files a/src/main.ts and b/src/main.ts differ\n',
  ])('rejects apparent truncation or malformed diff syntax (%#.0s)', async (content) => {
    const { client } = fixture({ diff: content });
    await expect(client.capture(input)).rejects.toBeInstanceOf(SnapshotError);
    client.close();
  });
  it('accepts normal Unicode and spaces in supported relative paths', async () => {
    const { client } = fixture({
      compare: { ...comparison(), files: [{ ...file(), filename: 'src/日本語 😀 file.ts' }] },
    });
    expect((await client.capture(input)).files[0]?.filename).toBe('src/日本語 😀 file.ts');
    client.close();
  });
  it('captures removed files explicitly without fetching or fabricating contents', async () => {
    const { client, transport } = fixture({
      compare: { ...comparison(), files: [{ ...file(), status: 'removed' }] },
    });
    expect((await client.capture(input)).files[0]?.content).toBeNull();
    expect(transport.mock.calls.every(([url]) => !String(url).includes('/git/blobs/'))).toBe(true);
    client.close();
  });
  it.each([
    {
      sha: 'e'.repeat(40),
      encoding: 'base64',
      size: 4,
      content: Buffer.from('new\n').toString('base64'),
    },
    { sha: blobSha, encoding: 'utf8', size: 4, content: 'new\n' },
    { sha: blobSha, encoding: 'base64', size: 5, content: Buffer.from('new\n').toString('base64') },
    {
      sha: blobSha,
      encoding: 'base64',
      size: 4,
      content: Buffer.from('new\n').toString('base64') + '$',
    },
    { sha: blobSha, encoding: 'base64', size: 4, content: Buffer.from('bad\n').toString('base64') },
    { sha: blobSha, encoding: 'base64', size: 512 * 1024 + 1, content: '' },
  ])('rejects unbound, malformed or oversized immutable blobs (%j)', async (blob) => {
    const { client } = fixture({ blob });
    await expect(client.capture(input)).rejects.toMatchObject({ reason: 'response' });
    client.close();
  });
  it.each([Buffer.from([0xff, 0xfe]), Buffer.from('binary\0content')])(
    'rejects binary or invalid UTF8 contents (%j)',
    async (bytes) => {
      const sha = gitSha(bytes);
      const { client } = fixture({
        compare: { ...comparison(), files: [{ ...file(), sha }] },
        blob: { sha, encoding: 'base64', size: bytes.length, content: bytes.toString('base64') },
      });
      await expect(client.capture(input)).rejects.toMatchObject({ reason: 'response' });
      client.close();
    },
  );
  it('retains valid UTF8 byte-order marks and canonical empty contents', async () => {
    for (const text of ['\ufeffsource\n', '']) {
      const sha = gitSha(text);
      const { client } = fixture({
        compare: { ...comparison(), files: [{ ...file(), sha }] },
        blob: {
          sha,
          encoding: 'base64',
          size: Buffer.byteLength(text),
          content: Buffer.from(text).toString('base64'),
        },
      });
      expect((await client.capture(input)).files[0]?.content).toBe(text);
      client.close();
    }
  });
  it('includes actual full source text in the canonical content hash', async () => {
    const first = fixture();
    const text = 'changed full source\n';
    const sha = gitSha(text);
    const second = fixture({
      compare: { ...comparison(), files: [{ ...file(), sha }] },
      blob: {
        sha,
        encoding: 'base64',
        size: Buffer.byteLength(text),
        content: Buffer.from(text).toString('base64'),
      },
    });
    const one = await first.client.capture(input);
    const two = await second.client.capture(input);
    expect(two.files[0]?.content).toBe(text);
    expect(two.contentHash).not.toBe(one.contentHash);
    first.client.close();
    second.client.close();
  });
  it('accepts exactly the fulltext byte ceilings and rejects aggregate overflow', async () => {
    const text = 'é'.repeat(256 * 1024);
    const sha = gitSha(text);
    const blob = {
      sha,
      encoding: 'base64',
      size: Buffer.byteLength(text),
      content: Buffer.from(text).toString('base64'),
    };
    for (const count of [8, 9]) {
      const metadata = { ...pr(), changed_files: count };
      const entries = Array.from({ length: count }, (_, index) => ({
        ...file(),
        filename: `src/${index}.ts`,
        sha,
      }));
      const { client } = fixture({
        initial: metadata,
        final: metadata,
        compare: { ...comparison(), files: entries },
        blob,
      });
      if (count === 8) expect((await client.capture(input)).files).toHaveLength(8);
      else await expect(client.capture(input)).rejects.toMatchObject({ reason: 'response' });
      client.close();
    }
  });
  it('snapshots caller input before an await', async () => {
    const mutable = { ...input };
    const reference = { ...binding };
    const { transport } = fixture();
    const client = createSnapshotClientInternal(reference, env, transport);
    const result = client.capture(mutable);
    mutable.expectedHeadSha = 'e'.repeat(40);
    mutable.pullNumber = 999;
    reference.repositoryId = 999;
    reference.owner = 'evil';
    expect((await result).repositoryId).toBe(123);
    client.close();
  });
  it('does not start network for an already cancelled request', async () => {
    const { client, transport } = fixture();
    const controller = new AbortController();
    controller.abort();
    await expect(client.capture(input, controller.signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
    expect(transport).not.toHaveBeenCalled();
    client.close();
  });
  it('does not return success when cancelled during the final read', async () => {
    const controller = new AbortController();
    let pulls = 0;
    const { client } = fixture({
      intercept: async (url) => {
        if (url.endsWith('/pulls/7') && ++pulls === 2) {
          controller.abort();
          return json(pr());
        }
        return undefined;
      },
    });
    await expect(client.capture(input, controller.signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
    client.close();
  });
  it('fails concurrent capture and close cancels the owned operation', async () => {
    let release: (() => void) | undefined;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { client } = fixture({
      intercept: async (url) => {
        if (url.endsWith('/pulls/7')) await barrier;
        return undefined;
      },
    });
    const capture = client.capture(input);
    await expect(client.capture(input)).rejects.toMatchObject({ reason: 'busy' });
    client.close();
    release!();
    await expect(capture).rejects.toMatchObject({ reason: 'closed' });
    await expect(client.capture(input)).rejects.toMatchObject({ reason: 'closed' });
  });
  it('enforces the whole-capture deadline across individually timely requests', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let started: (() => void) | undefined;
    const beginning = new Promise<void>((resolve) => {
      started = resolve;
    });
    const { client } = fixture({
      intercept: async (_url, init) => {
        started!();
        await new Promise<void>((resolve, reject) => {
          const done = () => {
            init?.signal?.removeEventListener('abort', abort);
            resolve();
          };
          const timer = setTimeout(done, 9000);
          const abort = () => {
            clearTimeout(timer);
            init?.signal?.removeEventListener('abort', abort);
            reject(new Error('cancelled synthetic request'));
          };
          init?.signal?.addEventListener('abort', abort, { once: true });
        });
        return undefined;
      },
    });
    const result = client.capture(input).catch((error: unknown) => error);
    await beginning;
    await vi.advanceTimersByTimeAsync(40000);
    expect(await result).toMatchObject({ reason: 'timeout' });
    expect(vi.getTimerCount()).toBe(0);
    client.close();
  });
  it('maps transport errors without including response bodies or secrets', async () => {
    const { client } = fixture({
      intercept: async () => {
        throw new Error('SECRET private-key/token');
      },
    });
    const error = await client.capture(input).catch((reason: unknown) => reason);
    expect(error).toMatchObject({ reason: 'transport' });
    expect(String(error)).not.toMatch(/SECRET|private-key/);
    client.close();
  });
});
