// Run against a production-only pnpm deploy directory; all credentials and transport are synthetic.
import assert from 'node:assert/strict';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(process.argv[2] ?? '');
if (!process.argv[2]) throw new Error('Supply the production package directory');
const dir = mkdtempSync(join(tmpdir(), 'ctr-production-proof-'));
try {
  const key = join(dir, 'synthetic.pem');
  const preload = join(dir, 'preload.mjs');
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  writeFileSync(key, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  writeFileSync(
    preload,
    `globalThis.fetch = async (url, options) => { if (String(url) !== 'https://api.github.com/app/hook/deliveries?per_page=100' || options.redirect !== 'manual') throw Error('unexpected request'); return new Response(JSON.stringify([{id:7,delivered_at:'2026-01-01T00:00:00Z',status_code:200,redelivery:false,payload:'SECRET_MARKER'}])); };`,
  );
  const env = { CTR_REVIEW_APP_CLIENT_ID: 'Iv1.synthetic', CTR_REVIEW_APP_PRIVATE_KEY_PATH: key };
  function run(args) {
    const result = spawnSync(process.execPath, args, { env, encoding: 'utf8', timeout: 10000 });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout + result.stderr, /SECRET_MARKER|Bearer |-----BEGIN/);
    return result.stdout;
  }
  const output = run(['--import', preload, join(root, 'dist/cli.js'), 'review']);
  assert.deepEqual(JSON.parse(output), [
    { id: 7, deliveredAt: '2026-01-01T00:00:00Z', statusCode: 200, redelivery: false },
  ]);
  run([
    '--import',
    preload,
    '--input-type=module',
    '-e',
    `import { listDeliveries } from ${JSON.stringify(pathToFileURL(join(root, 'dist/index.js')).href)}; if ((await listDeliveries('review'))[0].id !== 7) process.exit(1);`,
  ]);
  process.stdout.write('Synthetic production CLI and import passed\n');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
