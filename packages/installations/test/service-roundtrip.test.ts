import { fork, spawn, type ChildProcess } from 'node:child_process';
import { createHmac, generateKeyPairSync, randomUUID, verify } from 'node:crypto';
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
    it('reconciles and replays the lifecycle through the actual CLI and restricted store', async () => {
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
      let state: 'active' | 'suspended' | 'deleted' = 'active';
      let repositoryIds = [301];
      let failNextRepositoryListing = false;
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
            if (state !== 'active') serverFailure = true;
            if (authorization !== `Bearer ${installationCredential}`) serverFailure = true;
            if (failNextRepositoryListing) {
              failNextRepositoryListing = false;
              return json({ message: 'synthetic acquisition failure' }, 503);
            }
            return json({
              total_count: repositoryIds.length,
              repositories: repositoryIds.map((id) => ({
                id,
                owner: { id: 42, login: 'installation-org' },
                name: `example-${id}`,
                full_name: `installation-org/example-${id}`,
                default_branch: 'main',
                archived: false,
              })),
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
          if (request.url === '/app/installations/101' && state === 'deleted') return json({}, 404);
          if (request.url === '/app/installations/101')
            return json({
              id: 101,
              app_id: 201,
              account: { id: 42 },
              repository_selection: 'selected',
              updated_at: '2026-11-13T00:00:00Z',
              suspended_at: state === 'suspended' ? '2026-11-13T12:00:00Z' : null,
            });
          if (request.url === '/app/installations/101/access_tokens' && request.method === 'POST') {
            if (state !== 'active') serverFailure = true;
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
        const signedConfigPath = join(root, 'signed-config.json');
        const webhookSecretPath = join(root, 'hook-key');
        const secret = randomUUID();
        await writeFile(webhookSecretPath, secret, { mode: 0o600 });
        await writeFile(
          signedConfigPath,
          JSON.stringify({
            app: 'review',
            clientId: 'Iv1.synthetic',
            privateKeyPath: keyPath,
            databaseUrl: ready.connectionString,
            schema: ready.schema,
            webhookSecretPath,
          }),
          { mode: 0o600 },
        );
        const bodyPath = join(root, 'delivery.json');
        const headersPath = join(root, 'headers.json');
        async function delivery(id: string, action: string, event = 'installation') {
          const repositoriesEvent = action === 'added' || action === 'removed';
          const body = JSON.stringify({
            action,
            ...(event === 'repository' && { repository: { id: 301 } }),
            ...(repositoriesEvent
              ? {
                  repository_selection: 'selected',
                  repositories_added: action === 'added' ? [{ id: 303 }] : [],
                  repositories_removed: action === 'removed' ? [{ id: 302 }] : [],
                }
              : {}),
            installation: { id: 101, app_id: 201, account: { id: 42 } },
          });
          await writeFile(bodyPath, body, { mode: 0o600 });
          await writeFile(
            headersPath,
            JSON.stringify({
              'x-github-event':
                event === 'repository'
                  ? 'repository'
                  : repositoriesEvent
                    ? 'installation_repositories'
                    : 'installation',
              'x-github-delivery': id,
              'x-hub-signature-256':
                'sha256=' + createHmac('sha256', secret).update(body).digest('hex'),
            }),
            { mode: 0o600 },
          );
        }
        const run = (deliveryId: string, signed = false) =>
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
                  ...(signed
                    ? [
                        signedConfigPath,
                        '--webhook-body',
                        bodyPath,
                        '--webhook-headers',
                        headersPath,
                      ]
                    : [configPath, '--delivery', deliveryId]),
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
        const inspect = async () => {
          const inspected = message(fixture, 'inspection');
          fixture.send({ type: 'inspect' }, () => {});
          return inspected;
        };
        // The private file must be verified as received, before GitHub acquisition.
        const invalidId = randomUUID();
        await delivery(invalidId, 'created');
        await writeFile(bodyPath, '{}');
        expect(await run(invalidId, true)).toEqual({
          code: 1,
          stdout: '',
          stderr: 'Installation reconciliation unavailable\n',
        });
        expect(calls).toBe(0);
        expect(await inspect()).toMatchObject({ receipts: 0 });
        const transition = async (
          action: string,
          nextState: typeof state,
          revision: string,
          repositories: number,
          suspended: boolean,
        ) => {
          state = nextState;
          const deliveryId = randomUUID();
          await delivery(deliveryId, action);
          for (const status of ['applied', 'replayed']) {
            const scopeChange = action === 'added' || action === 'removed';
            const result = await run(deliveryId, scopeChange || status === 'applied');
            expect(result.code).toBe(0);
            expect(result.stderr).toBe('');
            expect(JSON.parse(result.stdout)).toEqual({ status, revision, state: nextState });
            expect(await inspect()).toMatchObject({
              receipts: Number(revision),
              repositories,
              retainedRepositories: revision === '1' ? 1 : 2,
              ...(scopeChange && {
                boundRepositoryIds: repositoryIds,
                receiptRepositoryIds: { [revision]: repositoryIds },
              }),
              routes: suspended ? 0 : 1,
              suspended,
              revision,
              state: nextState,
            });
          }
          return deliveryId;
        };
        const activeDelivery = await transition('created', 'active', '1', 1, false);
        // The signed delta is deliberately stale: only the acquired membership is trusted.
        repositoryIds = [301, 302];
        const addDelivery = await transition('added', 'active', '2', 2, false);
        repositoryIds = [302];
        await transition('removed', 'active', '3', 1, false);
        // A transfer signal does not itself change scope; only a successful
        // authoritative listing can remove the old installation's binding.
        // Restore 301 so this transfer proves reconciliation removes an existing binding.
        repositoryIds = [301, 302];
        await transition('added', 'active', '4', 2, false);
        repositoryIds = [302];
        const transferDelivery = randomUUID();
        await delivery(transferDelivery, 'transferred', 'repository');
        failNextRepositoryListing = true;
        expect(await run(transferDelivery, true)).toEqual({
          code: 1,
          stdout: '',
          stderr: 'Installation reconciliation unavailable\n',
        });
        expect(await inspect()).toMatchObject({
          receipts: 4,
          boundRepositoryIds: [301, 302],
          receiptRepositoryIds: {
            '1': [301],
            '2': [301, 302],
            '3': [302],
            '4': [301, 302],
          },
          revision: '4',
          state: 'active',
        });
        const appliedTransfer = await run(transferDelivery, true);
        expect(appliedTransfer.code).toBe(0);
        expect(appliedTransfer.stderr).toBe('');
        expect(JSON.parse(appliedTransfer.stdout)).toEqual({
          status: 'applied',
          revision: '5',
          state: 'active',
        });
        expect(await inspect()).toMatchObject({
          receipts: 5,
          boundRepositoryIds: [302],
          receiptRepositoryIds: {
            '1': [301],
            '2': [301, 302],
            '3': [302],
            '4': [301, 302],
            '5': [302],
          },
          revision: '5',
          state: 'active',
        });
        const replayedTransfer = await run(transferDelivery, true);
        expect(replayedTransfer.code).toBe(0);
        expect(replayedTransfer.stderr).toBe('');
        expect(JSON.parse(replayedTransfer.stdout)).toEqual({
          status: 'replayed',
          revision: '5',
          state: 'active',
        });
        expect(await inspect()).toMatchObject({
          receipts: 5,
          boundRepositoryIds: [302],
          receiptRepositoryIds: {
            '1': [301],
            '2': [301, 302],
            '3': [302],
            '4': [301, 302],
            '5': [302],
          },
          revision: '5',
          state: 'active',
        });
        // A valid signed delivery cannot reuse an ID with a different observation.
        await delivery(addDelivery, 'added');
        const signedConflict = await run(addDelivery, true);
        expect(signedConflict).toEqual({
          code: 1,
          stdout: '',
          stderr: 'Installation reconciliation unavailable\n',
        });
        expect(await inspect()).toMatchObject({
          receipts: 5,
          boundRepositoryIds: [302],
          receiptRepositoryIds: {
            '1': [301],
            '2': [301, 302],
            '3': [302],
            '4': [301, 302],
            '5': [302],
          },
          revision: '5',
        });
        await transition('suspend', 'suspended', '6', 0, true);
        // A delivery ID is bound to its observation: a later, different capture
        // cannot be presented as a replay or mutate the current state.
        const conflict = await run(activeDelivery);
        expect(conflict.code).toBe(1);
        expect(conflict.stdout).toBe('');
        expect(conflict.stderr).toBe('Installation reconciliation unavailable\n');
        expect(await inspect()).toMatchObject({
          receipts: 6,
          repositories: 0,
          routes: 0,
          suspended: true,
          revision: '6',
          state: 'suspended',
        });
        await transition('unsuspend', 'active', '7', 1, false);
        await transition('deleted', 'deleted', '8', 0, true);
        // A deleted binding cannot be reactivated by this control capability.
        state = 'active';
        const revival = await run(randomUUID());
        expect(revival.code).toBe(1);
        expect(revival.stdout).toBe('');
        expect(revival.stderr).toBe('Installation reconciliation unavailable\n');
        expect(await inspect()).toMatchObject({
          receipts: 8,
          repositories: 0,
          retainedRepositories: 2,
          routes: 0,
          suspended: true,
          revision: '8',
          state: 'deleted',
        });
        expect(serverFailure).toBe(false);
        expect(calls).toBe(101);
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
