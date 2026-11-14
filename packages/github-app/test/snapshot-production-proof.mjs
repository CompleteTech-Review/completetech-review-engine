// Execute against a built --prod deploy directory. Only Node built-ins are used;
// generated keys and a fetch replacement ensure that no GitHub request is made.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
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
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

// Read file metadata and contents from one no-follow descriptor.
function readArtifact(path) {
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    return { bytes: readFileSync(file), info: fstatSync(file) };
  } finally {
    closeSync(file);
  }
}

if (process.argv.length !== 3) throw new Error('Supply the built production package directory');
const root = resolve(process.argv[2]);
const directory = mkdtempSync(join(tmpdir(), 'ctr-snapshot-production-'));
const syntheticToken = 'ghs_123_' + 'A'.repeat(180) + '.' + 'B-'.repeat(90) + '.' + 'C_'.repeat(80);
const headSha = 'a'.repeat(40);
const baseSha = 'b'.repeat(40);
const mergeBaseSha = 'c'.repeat(40);
const text = 'export const label = "café";\n';
const bytes = Buffer.from(text, 'utf8');
const blobSha = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
const diff =
  'diff --git a/example.ts b/example.ts\n--- a/example.ts\n+++ b/example.ts\n@@ -0,0 +1 @@\n+' +
  text;

try {
  const publicKeys = {};
  const configs = {};
  for (const app of ['review', 'planner']) {
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const key = join(directory, `${app}.pem`);
    writeFileSync(key, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    publicKeys[app] = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const prefix = `CTR_${app.toUpperCase()}_APP`;
    configs[app] = {
      [`${prefix}_CLIENT_ID`]: `Iv1.${app}`,
      [`${prefix}_PRIVATE_KEY_PATH`]: key,
      SYNTHETIC_APP: app,
    };
  }
  const preload = join(directory, 'synthetic-fetch.mjs');
  writeFileSync(
    preload,
    `
import assert from 'node:assert/strict';
import { verify } from 'node:crypto';
const keys = ${JSON.stringify(publicKeys)};
const app = process.env.SYNTHETIC_APP;
const token = ${JSON.stringify(syntheticToken)};
let step = 0;
const paths = [
  '/app/installations/11/access_tokens', '/repos/complete/synthetic/pulls/7',
  '/repos/complete/synthetic/compare/${baseSha}...${headSha}?per_page=1',
  '/repos/complete/synthetic/compare/${baseSha}...${headSha}?per_page=1',
  '/repos/complete/synthetic/git/blobs/${blobSha}', '/repos/complete/synthetic/pulls/7'
];
globalThis.fetch = async (input, options) => {
  const url = new URL(input);
  const current = step++;
  const headers = new Headers(options.headers);
  assert.equal(url.origin, 'https://api.github.com');
  assert.equal(url.pathname + url.search, paths[current]);
  assert.equal(options.method, current === 0 ? 'POST' : 'GET');
  assert.equal(options.redirect, 'manual');
  assert.equal(headers.get('user-agent'), 'ctr-pr-snapshot');
  assert.equal(headers.get('x-github-api-version'), '2026-03-10');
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
  if (current === 1 || current === 5) return new Response(JSON.stringify({number: 7, changed_files: 1, base: {sha: '${baseSha}', repo: {id: 23}}, head: {sha: '${headSha}'}}));
  if (current === 2) return new Response(JSON.stringify({base_commit: {sha: '${baseSha}'}, merge_base_commit: {sha: '${mergeBaseSha}'}, files: [{filename: 'example.ts', status: 'added', sha: '${blobSha}', additions: 1, deletions: 0, changes: 1}]}));
  if (current === 3) return new Response(${JSON.stringify(diff)});
  if (current === 4) return new Response(JSON.stringify({sha: '${blobSha}', encoding: 'base64', size: ${bytes.length}, content: '${bytes.toString('base64')}'}));
  throw new Error('SYNTHETIC_PRIVATE_RESPONSE_MARKER');
};
process.on('exit', () => { if (!process.exitCode && step && step !== paths.length) process.exitCode = 91; });
`,
  );

  function run(arguments_, env) {
    const result = spawnSync(process.execPath, ['--import', preload, ...arguments_], {
      env,
      encoding: 'utf8',
      timeout: 10000,
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.equal(
      (result.stdout + result.stderr).includes(syntheticToken),
      false,
      'Installation credential leaked to command output',
    );
    assert.doesNotMatch(
      result.stdout + result.stderr,
      /SYNTHETIC_PRIVATE_RESPONSE_MARKER|Bearer |-----BEGIN|eyJ/,
    );
    return result.stdout;
  }
  const help = run([join(root, 'dist/snapshot-cli.js'), '--help'], {});
  assert.match(help, /ctr-pr-snapshot <review\|planner>/);
  for (const app of ['review', 'planner']) {
    const output = join(directory, `${app}-artifacts`);
    mkdirSync(output, { mode: 0o700 });
    const summary = JSON.parse(
      run(
        [
          join(root, 'dist/snapshot-cli.js'),
          app,
          '11',
          '23',
          'complete',
          'synthetic',
          '7',
          headSha,
          output,
        ],
        configs[app],
      ),
    );
    assert.deepEqual(summary, {
      path: join(output, `${summary.contentHash}.json`),
      contentHash: summary.contentHash,
    });
    assert.deepEqual(readdirSync(output), [`${summary.contentHash}.json`]);
    const published = readArtifact(summary.path);
    assert.equal(published.info.mode & 0o777, 0o600);
    const artifact = JSON.parse(published.bytes.toString('utf8'));
    const { contentHash, ...content } = artifact;
    assert.equal(contentHash, summary.contentHash);
    assert.equal(createHash('sha256').update(JSON.stringify(content)).digest('hex'), contentHash);
    assert.deepEqual(content, {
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
          filename: 'example.ts',
          status: 'added',
          sha: blobSha,
          additions: 1,
          deletions: 0,
          changes: 1,
          content: text,
        },
      ],
    });
    const importedHash = run(
      [
        '--input-type=module',
        '-e',
        `
import assert from 'node:assert/strict';
import { createSnapshotClient } from ${JSON.stringify(pathToFileURL(join(root, 'dist/index.js')).href)};
const client = createSnapshotClient({app: ${JSON.stringify(app)}, installationId: 11, repositoryId: 23, owner: 'complete', repo: 'synthetic'});
try {
  const snapshot = await client.capture({pullNumber: 7, expectedHeadSha: '${headSha}'});
  assert.deepEqual(snapshot, ${JSON.stringify(artifact)});
  process.stdout.write(snapshot.contentHash);
} finally { client.close(); }
`,
      ],
      configs[app],
    ).trim();
    assert.equal(importedHash, contentHash);
  }
  process.stdout.write(
    'Synthetic production snapshot CLI and import passed for review and planner\n',
  );
} finally {
  rmSync(directory, { recursive: true, force: true });
}
