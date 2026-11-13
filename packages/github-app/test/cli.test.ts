import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
let dir: string;
let cli: string;
let preload: string;
let key: string;
let planner: string;
const marker = 'RESPONSE_SECRET_MARKER';

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'ctr-cli-test-'));
  const compiler = require.resolve('typescript/bin/tsc');
  const build = spawnSync(
    process.execPath,
    [compiler, '-p', resolve('tsconfig.build.json'), '--outDir', join(dir, 'dist')],
    { env: {}, encoding: 'utf8', timeout: 30000 },
  );
  if (build.error || build.status !== 0)
    throw new Error(`synthetic build failed: ${build.error?.message ?? build.status}`);
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  cli = join(dir, 'dist', 'cli.js');
  key = join(dir, 'review.pem');
  planner = join(dir, 'planner.pem');
  const reviewPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const plannerPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  writeFileSync(key, reviewPair.privateKey.export({ format: 'pem', type: 'pkcs8' }), {
    mode: 0o600,
  });
  writeFileSync(planner, plannerPair.privateKey.export({ format: 'pem', type: 'pkcs8' }), {
    mode: 0o600,
  });
  const pub = [reviewPair, plannerPair].map((p) =>
    p.publicKey.export({ format: 'pem', type: 'spki' }).toString(),
  );
  preload = join(dir, 'preload.mjs');
  writeFileSync(
    preload,
    `
import { verify } from 'node:crypto';
globalThis.fetch = async (url, options) => {
  const h = new Headers(options.headers);
  const token = h.get('authorization').slice(7).split('.');
  const claims = JSON.parse(Buffer.from(token[1], 'base64url'));
  const keys = ${JSON.stringify(pub)};
  const which = claims.iss === 'Iv1.review' ? 0 : claims.iss === 'planner' ? 1 : -1;
  if (String(url) !== 'https://api.github.com/app/hook/deliveries?per_page=100' || options.method !== 'GET' || options.redirect !== 'manual' || h.get('user-agent') !== 'ctr-app-deliveries' || which < 0 || !verify('RSA-SHA256', Buffer.from(token[0]+'.'+token[1]), keys[which], Buffer.from(token[2], 'base64url'))) throw Error('${marker}');
  if (process.env.SYNTHETIC_HTTP_ERROR === 'yes') return new Response('${marker}', {status: 401});
  return new Response(JSON.stringify([{ id: 7, delivered_at: '2026-01-01T00:00:00Z', status_code: 200, redelivery: false, payload: '${marker}' }]));
};`,
  );
}, 40000);
afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function run(args: string[], extra: Record<string, string> = {}) {
  const result = spawnSync(process.execPath, ['--import', preload, cli, ...args], {
    env: extra,
    encoding: 'utf8',
    timeout: 5000,
  });
  if (result.error) throw new Error(`synthetic child failed: ${result.error.message}`);
  expect(result.stdout + result.stderr).not.toContain(marker);
  expect(result.stdout + result.stderr).not.toMatch(/-----BEGIN|Bearer |eyJ|\n\s+at /);
  return result;
}

it('exercises emitted CLI help, selected app wiring and redacted errors', () => {
  const review = { CTR_REVIEW_APP_CLIENT_ID: 'Iv1.review', CTR_REVIEW_APP_PRIVATE_KEY_PATH: key };
  const plannerEnv = {
    CTR_PLANNER_APP_CLIENT_ID: 'planner',
    CTR_PLANNER_APP_PRIVATE_KEY_PATH: planner,
  };
  const help = run(['--help']);
  expect(help.status).toBe(0);
  expect(help.stdout).toContain('review|planner');
  for (const [app, config] of [
    ['review', review],
    ['planner', plannerEnv],
  ] as const) {
    const result = run([app], config);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toEqual([
      { id: 7, deliveredAt: '2026-01-01T00:00:00Z', statusCode: 200, redelivery: false },
    ]);
  }
  for (const [args, config, message] of [
    [
      ['planner'],
      { ...review, GITHUB_TOKEN: 'SYNTHETIC_AMBIENT', GH_TOKEN: 'SYNTHETIC_AMBIENT' },
      'configuration',
    ],
    [['review', 'extra'], review, 'configuration'],
    [['review'], { ...review, SYNTHETIC_HTTP_ERROR: 'yes' }, 'http (401)'],
  ] as const) {
    const result = run([...args], config);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe(`Delivery listing failed: ${message}\n`);
  }
});

it('rejects an owned FIFO without waiting for a writer', () => {
  const fifo = join(dir, 'synthetic.fifo');
  const made = spawnSync('/usr/bin/mkfifo', [fifo], { env: {}, encoding: 'utf8', timeout: 5000 });
  if (made.error || made.status !== 0)
    throw new Error(`fixture creation failed: ${made.error?.message ?? made.status}`);
  const result = run(['review'], {
    CTR_REVIEW_APP_CLIENT_ID: 'Iv1.review',
    CTR_REVIEW_APP_PRIVATE_KEY_PATH: fifo,
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toBe('Delivery listing failed: configuration\n');
});
