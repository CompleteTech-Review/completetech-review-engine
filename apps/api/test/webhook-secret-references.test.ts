import { createHmac } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseConfig } from '@ctr/config';
import { buildApp } from '../src/app.js';
import { resolveWebhookSecretReferences } from '../src/webhook-secret-references.js';

const names = [
  'GITHUB_WEBHOOK_SECRET',
  'GITHUB_WEBHOOK_SECRET_PREVIOUS',
  'GITHUB_PLANNER_WEBHOOK_SECRET',
  'GITHUB_PLANNER_WEBHOOK_SECRET_PREVIOUS',
] as const;
const values = [
  'review-current-example',
  'review-previous-example',
  'planner-current-example',
  'planner-previous-example',
];
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'webhook-ref-test-'));
  directories.push(dir);
  const env: NodeJS.ProcessEnv = {
    CTR_WEBHOOK_SECRET_MODE: 'files',
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
  };
  for (const [i, name] of names.entries()) {
    const path = join(dir, String(i));
    await writeFile(path, values[i]!);
    env[`${name}_FILE`] = path;
  }
  return { dir, env };
}

describe('webhook secret references', () => {
  it('loads all four secrets without mutating the input or process environment and verifies each app independently', async () => {
    const { env } = await fixture();
    const before = { ...env };
    const processBefore = { ...process.env };
    const resolved = await resolveWebhookSecretReferences(env);
    expect(env).toEqual(before);
    expect(process.env).toEqual(processBefore);
    const app = buildApp({ config: parseConfig(resolved) });
    try {
      const body = '{"action":"opened"}';
      for (const [i, secret] of values.entries()) {
        for (const [j, route] of [
          '/github/webhooks/review',
          '/github/webhooks/planner',
        ].entries()) {
          const signature = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
          const response = await app.inject({
            method: 'POST',
            url: route,
            payload: body,
            headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
          });
          expect(response.statusCode).toBe(Math.floor(i / 2) === j ? 503 : 401);
        }
      }
    } finally {
      await app.close();
    }
  });
  it('uses a startup snapshot until a new resolution and removes the retired key', async () => {
    const { env } = await fixture();
    const oldConfig = parseConfig(await resolveWebhookSecretReferences(env));
    await writeFile(env.GITHUB_WEBHOOK_SECRET_FILE!, 'review-replacement-example');
    delete env.GITHUB_WEBHOOK_SECRET_PREVIOUS_FILE;
    const newConfig = parseConfig(await resolveWebhookSecretReferences(env));
    expect(oldConfig.GITHUB_WEBHOOK_SECRET).toBe(values[0]);
    expect(oldConfig.GITHUB_WEBHOOK_SECRET_PREVIOUS).toBe(values[1]);
    expect(newConfig.GITHUB_WEBHOOK_SECRET).toBe('review-replacement-example');
    expect(newConfig.GITHUB_WEBHOOK_SECRET_PREVIOUS).toBeUndefined();
    expect(newConfig.GITHUB_PLANNER_WEBHOOK_SECRET_PREVIOUS).toBe(values[3]);
    const app = buildApp({ config: newConfig });
    try {
      const body = '{"action":"opened"}';
      for (const [secret, status] of [
        ['review-replacement-example', 503],
        [values[0]!, 401],
        [values[1]!, 401],
      ] as const) {
        const signature = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
        const response = await app.inject({
          method: 'POST',
          url: '/github/webhooks/review',
          payload: body,
          headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
        });
        expect(response.statusCode).toBe(status);
      }
    } finally {
      await app.close();
    }
  });
  it('leaves legacy input intact and supports independently optional pairs', async () => {
    const legacy = { GITHUB_WEBHOOK_SECRET: values[0] };
    expect(await resolveWebhookSecretReferences(legacy)).toEqual(legacy);
    const { env } = await fixture();
    delete env.GITHUB_WEBHOOK_SECRET_PREVIOUS_FILE;
    delete env.GITHUB_PLANNER_WEBHOOK_SECRET_FILE;
    delete env.GITHUB_PLANNER_WEBHOOK_SECRET_PREVIOUS_FILE;
    const config = parseConfig(await resolveWebhookSecretReferences(env));
    expect(config.GITHUB_WEBHOOK_SECRET).toBe(values[0]);
    expect(config.GITHUB_PLANNER_WEBHOOK_SECRET).toBeUndefined();
  });
  it('rejects mixed inline values, invalid modes, missing and invalid files and invalid pairs with fixed errors', async () => {
    const { dir, env } = await fixture();
    const bad = join(dir, 'private-path-marker');
    for (const contents of ['', 'short', 'x'.repeat(4097), Buffer.from([0xff])]) {
      await writeFile(bad, contents);
      const candidate = { ...env, GITHUB_WEBHOOK_SECRET_FILE: bad };
      await expect(resolveWebhookSecretReferences(candidate)).rejects.toThrow(
        'Invalid webhook secret references',
      );
    }
    const cases: NodeJS.ProcessEnv[] = [
      { ...env, GITHUB_WEBHOOK_SECRET: 'sensitive-inline-marker' },
      { ...env, GITHUB_PLANNER_WEBHOOK_SECRET_PREVIOUS: '' },
      { ...env, CTR_WEBHOOK_SECRET_MODE: 'typo' },
      { ...env, GITHUB_WEBHOOK_SECRET_FILE: join(dir, 'missing') },
      { ...env, GITHUB_WEBHOOK_SECRET_FILE: dir },
      { ...env, GITHUB_WEBHOOK_SECRET_FILE: '' },
      { ...env, GITHUB_WEBHOOK_SECRET_FILE: undefined },
      { ...env, GITHUB_PLANNER_WEBHOOK_SECRET_FILE: undefined },
    ];
    for (const candidate of cases) {
      try {
        await resolveWebhookSecretReferences(candidate);
        throw new Error('unexpected success');
      } catch (error) {
        expect(String(error)).toBe('Error: Invalid webhook secret references');
      }
    }
  });
  it('fails the actual entrypoint before listening and keeps errors private', async () => {
    const { dir, env } = await fixture();
    const path = join(dir, 'private-path-marker');
    await writeFile(path, 'private-value-marker');
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
      cwd: process.cwd(),
      encoding: 'utf8',
      timeout: 15000,
      env: {
        PATH: process.env.PATH,
        ...env,
        GITHUB_WEBHOOK_SECRET_FILE: path,
        GITHUB_WEBHOOK_SECRET: 'private-inline-marker',
      },
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('API startup failed');
    for (const marker of [path, 'private-value-marker', 'private-inline-marker'])
      expect(result.stderr).not.toContain(marker);
  });
});
