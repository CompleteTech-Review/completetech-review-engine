import { fork, spawn, type ChildProcess } from 'node:child_process';
import { generateKeyPairSync, randomUUID, verify } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const installationCredential = `ghs_123_${'a'.repeat(180)}.${'b'.repeat(180)}.${'c'.repeat(150)}`;

function message(child: ChildProcess, expected: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Owned fixture readiness timed out'));
    }, 30_000);
    const exited = () => {
      cleanup();
      reject(new Error('Owned fixture exited'));
    };
    const received = (value: unknown) => {
      if (!value || typeof value !== 'object') return;
      const v = value as Record<string, unknown>;
      if (v.type === expected) {
        cleanup();
        resolve(v);
      } else if (v.type === 'failure') exited();
    };
    const cleanup = () => {
      clearTimeout(timer);
      child.removeListener('exit', exited);
      child.removeListener('message', received);
    };
    child.once('exit', exited);
    child.on('message', received);
  });
}

function protectFixture(child: ChildProcess): void {
  child.on('error', () => {});
}
function requestStop(child: ChildProcess): void {
  if (child.connected) child.send({ type: 'stop' }, () => {});
}

describe.skipIf(process.env.CTR_INSTALLATION_INTEGRATION !== '1')(
  'actual installation operator roundtrip',
  () => {
    it('cleans up after a failed fixture startup without an unhandled IPC error', async () => {
      const fixturePath = fileURLToPath(
        new URL('../../db/test/support/installation-service-fixture.ts', import.meta.url),
      );
      const loader = fileURLToPath(
        new URL('../../db/node_modules/tsx/dist/loader.mjs', import.meta.url),
      );
      const child = fork(fixturePath, [], {
        execArgv: ['--import', loader],
        env: { ...process.env, CTR_TEST_PG_BINDIR: '/nonexistent/ctr-pg' },
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      });
      protectFixture(child);
      const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
      await expect(message(child, 'ready')).rejects.toThrow('Owned fixture exited');
      requestStop(child);
      await exited;
    }, 30_000);
    it('acquires from real HTTP, commits under a restricted login, and replays the actual CLI', async () => {
      const root = await mkdtemp(join(tmpdir(), 'installation-joined-'));
      const fixturePath = fileURLToPath(
        new URL('../../db/test/support/installation-service-fixture.ts', import.meta.url),
      );
      const loader = fileURLToPath(
        new URL('../../db/node_modules/tsx/dist/loader.mjs', import.meta.url),
      );
      // Both paths are relative to packages/installations/test below.
      const fixture = fork(fixturePath, [], {
        execArgv: ['--import', loader],
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      });
      fixture.stderr?.resume();
      // An IPC pipe may close after connected is checked; consume asynchronous send errors.
      protectFixture(fixture);
      const fixtureExit = new Promise<number | null>((resolve) => fixture.once('exit', resolve));
      const server = createServer();
      let calls = 0;
      let serverFailure = false;
      try {
        const ready = await message(fixture, 'ready');
        const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
        const keyPath = join(root, 'key.pem');
        await writeFile(keyPath, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), {
          mode: 0o600,
        });
        server.on('request', (request, response) => {
          calls++;
          const json = (value: unknown, status = 200) => {
            response.writeHead(status, { 'content-type': 'application/json' });
            response.end(JSON.stringify(value));
          };
          const authorization = request.headers.authorization ?? '';
          if (request.url?.startsWith('/installation/repositories?')) {
            if (authorization !== `Bearer ${installationCredential}`) serverFailure = true;
            return json({
              total_count: 1,
              repositories: [
                {
                  id: 301,
                  owner: { id: 42, login: 'installation-org' },
                  name: 'example',
                  full_name: 'installation-org/example',
                  default_branch: 'main',
                  archived: false,
                },
              ],
            });
          }
          const token = authorization.slice('Bearer '.length);
          const parts = token.split('.');
          if (
            parts.length !== 3 ||
            !verify(
              'RSA-SHA256',
              Buffer.from(`${parts[0]}.${parts[1]}`),
              pair.publicKey,
              Buffer.from(parts[2] ?? '', 'base64url'),
            )
          ) {
            serverFailure = true;
            return json({}, 401);
          }
          try {
            const claims = JSON.parse(
              Buffer.from(parts[1]!, 'base64url').toString('utf8'),
            ) as Record<string, unknown>;
            if (
              claims.iss !== 'Iv1.synthetic' ||
              typeof claims.exp !== 'number' ||
              claims.exp <= Date.now() / 1000
            )
              throw new Error('Invalid synthetic App identity');
          } catch {
            serverFailure = true;
            return json({}, 401);
          }
          if (request.url === '/app') return json({ id: 201 });
          if (request.url === '/app/installations/101')
            return json({
              id: 101,
              app_id: 201,
              account: { id: 42 },
              repository_selection: 'selected',
              updated_at: '2026-11-13T00:00:00Z',
              suspended_at: null,
            });
          if (request.url === '/app/installations/101/access_tokens' && request.method === 'POST') {
            return json(
              {
                token: installationCredential,
                expires_at: new Date(Date.now() + 3_600_000).toISOString(),
                permissions: { metadata: 'read' },
              },
              201,
            );
          }
          serverFailure = true;
          return json({}, 400);
        });
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Owned protocol unavailable');
        const configPath = join(root, 'config.json');
        await writeFile(
          configPath,
          JSON.stringify({
            app: 'review',
            clientId: 'Iv1.synthetic',
            privateKeyPath: keyPath,
            databaseUrl: ready.connectionString,
            schema: ready.schema,
          }),
          { mode: 0o600 },
        );
        const deliveryId = randomUUID();
        const run = () =>
          new Promise<{ code: number | null; stdout: string; stderr: string }>(
            (resolve, reject) => {
              const child = spawn(
                process.execPath,
                [
                  '--import',
                  loader,
                  '--import',
                  fileURLToPath(new URL('./support/loopback-fetch.mjs', import.meta.url)),
                  fileURLToPath(new URL('../src/cli.ts', import.meta.url)),
                  '--config',
                  configPath,
                  '--delivery',
                  deliveryId,
                ],
                {
                  env: {
                    ...process.env,
                    CTR_INSTALLATION_TEST_ORIGIN: `http://127.0.0.1:${address.port}`,
                  },
                  stdio: ['ignore', 'pipe', 'pipe'],
                  timeout: 45_000,
                },
              );
              let stdout = '';
              let stderr = '';
              child.stdout.on('data', (chunk: Buffer) => {
                stdout += chunk.toString();
              });
              child.stderr.on('data', (chunk: Buffer) => {
                stderr += chunk.toString();
              });
              child.once('error', reject);
              child.once('close', (code) => resolve({ code, stdout, stderr }));
            },
          );
        const first = await run();
        expect(first.code).toBe(0);
        expect(first.stderr).toBe('');
        expect(JSON.parse(first.stdout)).toEqual({
          status: 'applied',
          revision: '1',
          state: 'active',
        });
        const second = await run();
        expect(second.code).toBe(0);
        expect(second.stderr).toBe('');
        expect(JSON.parse(second.stdout)).toEqual({
          status: 'replayed',
          revision: '1',
          state: 'active',
        });
        expect(serverFailure).toBe(false);
        expect(calls).toBe(12);
        const inspected = message(fixture, 'inspection');
        fixture.send({ type: 'inspect' }, () => {});
        expect(await inspected).toMatchObject({ receipts: 1, repositories: 1, revision: '1' });
      } finally {
        server.closeAllConnections();
        if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
        requestStop(fixture);
        const kill = setTimeout(() => fixture.kill('SIGTERM'), 10_000);
        await fixtureExit.finally(() => clearTimeout(kill));
        await rm(root, { recursive: true, force: true });
      }
    }, 120_000);
  },
);
