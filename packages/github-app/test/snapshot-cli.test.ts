import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';

// Read file metadata and contents from one no-follow descriptor.
function readArtifact(path: string) {
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    return { bytes: readFileSync(file), info: fstatSync(file) };
  } finally {
    closeSync(file);
  }
}

const require = createRequire(import.meta.url);
const syntheticToken = 'ghs_123_' + 'A'.repeat(180) + '.' + 'B-'.repeat(90) + '.' + 'C_'.repeat(80);
const headSha = 'a'.repeat(40);
const baseSha = 'b'.repeat(40);
const mergeBaseSha = 'c'.repeat(40);
const text = 'export const message = "café";\n';
const textBytes = Buffer.from(text);
const blobSha = createHash('sha1')
  .update(`blob ${textBytes.length}\0`)
  .update(textBytes)
  .digest('hex');
const diff =
  'diff --git a/zeta.ts b/zeta.ts\nnew file mode 100644\n--- /dev/null\n+++ b/zeta.ts\n@@ -0,0 +1 @@\n+export const message = "café";\n' +
  'diff --git a/a-old.ts b/a-old.ts\ndeleted file mode 100644\n--- a/a-old.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-export const old = true;\n';
const marker = 'SYNTHETIC_PRIVATE_RESPONSE_MARKER';
let directory: string;
let cli: string;
let preload: string;
let reviewEnv: Record<string, string>;
let plannerEnv: Record<string, string>;

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), 'ctr-snapshot-cli-'));
  const built = spawnSync(
    process.execPath,
    [
      require.resolve('typescript/bin/tsc'),
      '-p',
      resolve('tsconfig.build.json'),
      '--outDir',
      join(directory, 'dist'),
    ],
    { env: {}, encoding: 'utf8', timeout: 30000 },
  );
  if (built.error || built.status !== 0)
    throw new Error(
      `Synthetic snapshot build failed: ${built.error?.message ?? built.status}\n${built.stdout}${built.stderr}`,
    );
  writeFileSync(join(directory, 'package.json'), '{"type":"module"}');
  cli = join(directory, 'dist', 'snapshot-cli.js');
  const publicKeys: Record<string, string> = {};
  for (const app of ['review', 'planner'] as const) {
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const key = join(directory, `${app}.pem`);
    writeFileSync(key, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    publicKeys[app] = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const prefix = `CTR_${app.toUpperCase()}_APP`;
    const config = { [`${prefix}_CLIENT_ID`]: `Iv1.${app}`, [`${prefix}_PRIVATE_KEY_PATH`]: key };
    if (app === 'review') reviewEnv = config;
    else plannerEnv = config;
  }
  preload = join(directory, 'snapshot-fetch.mjs');
  writeFileSync(
    preload,
    `
import assert from 'node:assert/strict';
import { verify } from 'node:crypto';
const keys = ${JSON.stringify(publicKeys)};
const app = process.env.SYNTHETIC_APP;
const scenario = process.env.SYNTHETIC_SCENARIO;
const token = ${JSON.stringify(syntheticToken)};
let step = 0;
const pull = { number: 7, changed_files: 2, base: {sha: '${baseSha}', repo: {id: 23}}, head: {sha: '${headSha}'} };
const comparison = { base_commit: {sha: '${baseSha}'}, merge_base_commit: {sha: '${mergeBaseSha}'}, files: [
  {filename: 'zeta.ts', status: 'added', sha: '${blobSha}', additions: 1, deletions: 0, changes: 1},
  {filename: 'a-old.ts', status: 'removed', sha: '${'d'.repeat(40)}', additions: 0, deletions: 1, changes: 1}
] };
const paths = [
  '/app/installations/11/access_tokens', '/repos/complete/synthetic/pulls/7',
  '/repos/complete/synthetic/compare/${baseSha}...${headSha}?per_page=1',
  '/repos/complete/synthetic/compare/${baseSha}...${headSha}?per_page=1',
  '/repos/complete/synthetic/git/blobs/${blobSha}', '/repos/complete/synthetic/pulls/7'
];
globalThis.fetch = async (input, options) => {
  const url = new URL(input);
  const headers = new Headers(options.headers);
  const current = step++;
  assert.equal(url.origin, 'https://api.github.com');
  assert.equal(url.pathname + url.search, paths[current]);
  assert.equal(options.redirect, 'manual');
  assert.equal(headers.get('user-agent'), 'ctr-pr-snapshot');
  assert.equal(headers.get('x-github-api-version'), '2026-03-10');
  assert.equal(options.method, current === 0 ? 'POST' : 'GET');
  assert.equal(headers.get('accept'), current === 3 ? 'application/vnd.github.diff' : 'application/vnd.github+json');
  if (current === 0) {
    assert.deepEqual(JSON.parse(options.body), {repository_ids: [23], permissions: {contents: 'read', pull_requests: 'read'}});
    const [header, payload, signature] = headers.get('authorization').slice(7).split('.');
    assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url')), {alg: 'RS256', typ: 'JWT'});
    const claims = JSON.parse(Buffer.from(payload, 'base64url'));
    assert.equal(claims.iss, 'Iv1.' + app);
    const now = Math.floor(Date.now() / 1000);
    assert.ok(claims.iat >= now - 65 && claims.iat <= now - 55);
    assert.ok(claims.exp > now && claims.exp - claims.iat <= 600);
    assert.ok(verify('RSA-SHA256', Buffer.from(header + '.' + payload), keys[app], Buffer.from(signature, 'base64url')));
    return new Response(JSON.stringify({token, expires_at: new Date(Date.now() + 3600000).toISOString(), permissions: {contents: 'read', pull_requests: 'read', metadata: 'read'}, repositories: [{id: 23}]}), {status: 201});
  }
  assert.equal(headers.get('authorization'), 'Bearer ' + token);
  if (current === 1 || current === 5)
    return new Response(JSON.stringify(current === 5 && scenario === 'stale' ? {...pull, head: {sha: '${'e'.repeat(40)}'}} : pull));
  if (current === 2) return new Response(JSON.stringify(comparison));
  if (current === 3) return new Response(${JSON.stringify(diff)});
  if (current === 4 && scenario === 'body-error') return new Response('${marker}');
  if (current === 4) return new Response(JSON.stringify({sha: '${blobSha}', encoding: 'base64', size: ${textBytes.length}, content: '${textBytes.toString('base64')}'}));
  throw new Error('${marker}');
};
process.on('exit', () => {
  if (!process.exitCode && step && step !== paths.length) process.exitCode = 91;
});
`,
  );
}, 40000);

afterAll(() => {
  if (directory) rmSync(directory, { recursive: true, force: true });
});

function outputDirectory(name: string): string {
  const path = join(directory, name);
  mkdirSync(path, { mode: 0o700 });
  return path;
}
function args(app: string, output: string): string[] {
  return [app, '11', '23', 'complete', 'synthetic', '7', headSha, output];
}
function run(arguments_: string[], config: Record<string, string> = {}) {
  const result = spawnSync(process.execPath, ['--import', preload, cli, ...arguments_], {
    env: config,
    encoding: 'utf8',
    timeout: 10000,
  });
  if (result.error) throw new Error(`Synthetic snapshot child failed: ${result.error.message}`);
  expect(result.stdout + result.stderr).not.toContain(syntheticToken);
  expect(result.stdout + result.stderr).not.toMatch(
    /SYNTHETIC_PRIVATE_RESPONSE_MARKER|Bearer |-----BEGIN|eyJ|\n\s+at /,
  );
  return result;
}

it('runs emitted help without credentials', () => {
  const result = run(['--help']);
  expect(result.status).toBe(0);
  expect(result.stderr).toBe('');
  expect(result.stdout).toContain('ctr-pr-snapshot <review|planner>');
});

it.each(['review', 'planner'] as const)(
  'publishes complete content through the emitted %s CLI with independent app authentication',
  (app) => {
    const output = outputDirectory(`success-${app}`);
    const result = run(args(app, output), {
      ...(app === 'review' ? reviewEnv : plannerEnv),
      SYNTHETIC_APP: app,
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    const summary = JSON.parse(result.stdout) as { path: string; contentHash: string };
    expect(summary).toEqual({
      path: join(output, `${summary.contentHash}.json`),
      contentHash: summary.contentHash,
    });
    expect(readdirSync(output)).toEqual([`${summary.contentHash}.json`]);
    const published = readArtifact(summary.path);
    expect(published.info.mode & 0o777).toBe(0o600);
    const artifact = JSON.parse(published.bytes.toString('utf8')) as Record<string, unknown>;
    const { contentHash, ...content } = artifact;
    expect(contentHash).toBe(summary.contentHash);
    expect(createHash('sha256').update(JSON.stringify(content)).digest('hex')).toBe(contentHash);
    expect(content).toEqual({
      schemaVersion: 1,
      app,
      installationId: 11,
      repositoryId: 23,
      owner: 'complete',
      repo: 'synthetic',
      pullNumber: 7,
      headSha,
      baseSha,
      mergeBaseSha,
      diff,
      files: [
        {
          filename: 'a-old.ts',
          status: 'removed',
          sha: 'd'.repeat(40),
          additions: 0,
          deletions: 1,
          changes: 1,
          content: null,
        },
        {
          filename: 'zeta.ts',
          status: 'added',
          sha: blobSha,
          additions: 1,
          deletions: 0,
          changes: 1,
          content: text,
        },
      ],
    });
    const repeated = run(args(app, output), {
      ...(app === 'review' ? reviewEnv : plannerEnv),
      SYNTHETIC_APP: app,
    });
    expect(repeated.status).toBe(1);
    expect(repeated.stdout).toBe('');
    expect(repeated.stderr).toBe('Snapshot artifact publication failed\n');
    const retained = readArtifact(summary.path);
    expect(retained.bytes).toEqual(published.bytes);
    expect(retained.info.ino).toBe(published.info.ino);
    expect(readdirSync(output)).toEqual([`${summary.contentHash}.json`]);
  },
);

it('refuses cross-app and ambient credential fallback without publishing an artifact', () => {
  const output = outputDirectory('no-fallback');
  const result = run(args('planner', output), {
    ...reviewEnv,
    SYNTHETIC_APP: 'planner',
    GITHUB_TOKEN: 'SYNTHETIC_AMBIENT_TOKEN',
    GH_TOKEN: 'SYNTHETIC_AMBIENT_TOKEN',
  });
  expect(result.status).toBe(1);
  expect(result.stdout).toBe('');
  expect(result.stderr).toBe('Pull request snapshot failed: configuration\n');
  expect(readdirSync(output)).toEqual([]);
});

it.each([
  ['stale', 'stale'],
  ['body-error', 'response'],
] as const)('publishes no artifact for %s acquisition failure', (scenario, reason) => {
  const output = outputDirectory(scenario);
  const result = run(args('review', output), {
    ...reviewEnv,
    SYNTHETIC_APP: 'review',
    SYNTHETIC_SCENARIO: scenario,
  });
  expect(result.status).toBe(1);
  expect(result.stdout).toBe('');
  expect(result.stderr).toBe(`Pull request snapshot failed: ${reason}\n`);
  expect(readdirSync(output)).toEqual([]);
});
