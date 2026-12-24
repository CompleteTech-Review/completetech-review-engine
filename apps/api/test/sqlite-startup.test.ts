import { spawn } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { get } from 'node:http';
import { describe, expect, it } from 'vitest';
import { parseConfig } from '@ctr/config';
import { buildApp } from '../src/app.js';

const entry = 'src/index.ts';

describe('SQLite development startup', () => {
  it('keeps draft routes out of ordinary API startup and rejects mixed configurations', async () => {
    const config = parseConfig({ NODE_ENV: 'development', HOST: '127.0.0.1', LOG_LEVEL: 'silent' });
    const api = buildApp({ config });
    try {
      const response = await api.inject({
        method: 'POST',
        url: '/dev/review-drafts',
        payload: { summary: 'example' },
      });
      expect(response.statusCode).toBe(404);
    } finally {
      await api.close();
    }
    for (const invalid of [
      { ...config, HOST: '0.0.0.0' },
      { ...config, NODE_ENV: 'production' as const },
      { ...config, BILLING_MODE: 'stripe' as const },
      { ...config, DATABASE_URL: 'postgres://invalid/development' },
    ]) {
      expect(() =>
        buildApp({ config: invalid, sqliteDevelopment: { databasePath: ':memory:' } }),
      ).toThrow('isolated development');
    }
  });
  it('uses loopback and an ephemeral database, ignoring production integrations', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ctr-sqlite-startup-test-'));
    const child = spawn(process.execPath, ['--import', 'tsx', entry], {
      timeout: 15000,
      killSignal: 'SIGKILL',
      cwd: process.cwd(),
      env: {
        PATH: process.env.PATH,
        CTR_API_SQLITE_DEVELOPMENT: '1',
        TSX_DISABLE_CACHE: '1',
        TMPDIR: directory,
        NODE_ENV: 'development',
        HOST: '0.0.0.0',
        PORT: '9999',
        BILLING_MODE: 'stripe',
        GITHUB_WEBHOOK_SECRET: 'synthetic-secret-value',
        AUTHORIZATION_TENANT_DATABASE_URL: 'postgres://invalid/tenant',
        AUTHORIZATION_SECURITY_DATABASE_URL: 'postgres://invalid/security',
        OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const exited = once(child, 'close');
    try {
      const address = await new Promise<string>((resolve, reject) => {
        let output = '';
        child.stdout.on('data', (chunk: Buffer) => {
          output += chunk.toString();
          const match = /SQLite development API listening at (http:\/\/127\.0\.0\.1:\d+)\r?\n/.exec(
            output,
          );
          if (match?.[1]) resolve(match[1]);
        });
        child.once('error', reject);
        child.once('exit', () => reject(new Error('API exited before listening')));
      });
      expect(new URL(address).port).not.toBe('9999');
      expect(await (await fetch(`${address}/healthz`)).json()).toMatchObject({ status: 'ok' });
      expect(await (await fetch(`${address}/readyz`)).json()).toEqual({
        status: 'ready',
        checks: { database: 'sqlite' },
      });
      const created = await fetch(`${address}/dev/review-drafts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: address },
        body: JSON.stringify({ summary: 'Synthetic draft' }),
      });
      expect(created.status).toBe(201);
      const draft = await created.json();
      expect(await (await fetch(`${address}${created.headers.get('location')}`)).json()).toEqual(
        draft,
      );
      const draftUrl = `${address}${created.headers.get('location')}`;
      for (const host of ['untrusted.invalid', '127.0.0.1:1']) {
        const status = await new Promise<number | undefined>((resolve, reject) => {
          get(draftUrl, { headers: { host } }, (response) => {
            response.resume();
            resolve(response.statusCode);
          }).on('error', reject);
        });
        expect(status).toBe(403);
      }
      for (const origin of ['https://untrusted.invalid', 'null', 'http://127.0.0.1:1']) {
        expect((await fetch(draftUrl, { headers: { origin } })).status).toBe(403);
        const denied = await fetch(`${address}/dev/review-drafts`, {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json' },
          body: JSON.stringify({ summary: 'Should be rejected' }),
        });
        expect(denied.status).toBe(403);
      }
      expect((await fetch(address)).status).toBe(404);
      for (const url of [
        '/github/webhooks/review',
        '/github/webhooks/planner',
        '/webhooks/stripe',
        '/evidence/uploads',
      ]) {
        expect((await fetch(`${address}${url}`, { method: 'POST' })).status).toBe(404);
      }
      const [createdDirectory] = await readdir(directory);
      expect(createdDirectory).toMatch(/^ctr-api-sqlite-/);
      expect(await readdir(join(directory, createdDirectory!))).toContain('development.sqlite');
    } finally {
      child.kill('SIGTERM');
      try {
        expect((await exited)[0]).toBe(0);
        expect(await readdir(directory)).toEqual([]);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
  }, 25000);

  it('fails closed outside explicit development', async () => {
    const child = spawn(process.execPath, ['--import', 'tsx', entry], {
      timeout: 15000,
      killSignal: 'SIGKILL',
      cwd: process.cwd(),
      env: { PATH: process.env.PATH, CTR_API_SQLITE_DEVELOPMENT: '1', NODE_ENV: 'production' },
      stdio: 'ignore',
    });
    const [code] = await once(child, 'exit');
    expect(code).toBe(1);
  }, 20000);
});
