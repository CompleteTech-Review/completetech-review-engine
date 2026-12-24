import { fork, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer as createTcpServer, type AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  endpoint,
  ingressIntegrationEnabled as enabled,
  payload,
  secrets,
  send,
  useIngressFixture,
  type Database,
  type LocalQueue,
} from './support/durable-ingress-fixture.js';
import { proxyService } from './support/ingress-fault-proxy.js';
import { exerciseReference } from './support/ingress-reference.js';

const tsxLoader = import.meta.resolve('tsx');

function syntheticEnvironment(database: Database, queue: LocalQueue): NodeJS.ProcessEnv {
  // Whitelist process startup inputs instead of inheriting caller service credentials.
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['PATH', 'HOME', 'LANG', 'TMPDIR', 'XDG_RUNTIME_DIR', 'NODE_COMPILE_CACHE'])
    if (process.env[key] !== undefined) env[key] = process.env[key];
  return {
    ...env,
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    HOST: '127.0.0.1',
    INGRESS_MODE: 'local-reference',
    INGRESS_TENANT_DATABASE_URL: database.tenantDatabaseUrl,
    INGRESS_METADATA_DATABASE_URL: database.metadataDatabaseUrl,
    INGRESS_DATABASE_SCHEMA: database.schema,
    INGRESS_REVIEW_APP_ID: '101',
    INGRESS_PLANNER_APP_ID: '202',
    INGRESS_QUEUE_URL: queue.queueUrl,
    INGRESS_QUEUE_REGION: 'us-east-1',
    INGRESS_LOCAL_ENDPOINT: endpoint!,
    GITHUB_WEBHOOK_SECRET: secrets.review,
    GITHUB_PLANNER_WEBHOOK_SECRET: secrets.planner,
    TEST_REVIEW_SECRET: secrets.review,
    TEST_PLANNER_SECRET: secrets.planner,
  };
}
async function unusedLoopbackPort(): Promise<number> {
  const reservation = createTcpServer();
  await new Promise<void>((resolve, reject) => {
    reservation.once('error', reject);
    reservation.listen(0, '127.0.0.1', resolve);
  });
  const port = (reservation.address() as AddressInfo).port;
  await new Promise<void>((resolve, reject) =>
    reservation.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

async function eventually<T>(
  read: () => Promise<T | undefined>,
  milliseconds = 10_000,
): Promise<T> {
  const deadline = Date.now() + milliseconds;
  while (Date.now() < deadline) {
    const result = await read();
    if (result !== undefined) return result;
    await delay(50);
  }
  throw new Error('Timed out waiting for owned ingress state');
}
async function stopChild(child: ChildProcess, signal: NodeJS.Signals = 'SIGTERM') {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill(signal);
  const force = setTimeout(() => child.kill('SIGKILL'), 5000);
  try {
    await exited;
  } finally {
    clearTimeout(force);
  }
}

describe.skipIf(!enabled)('joined signed HTTP / owned PostgreSQL / supported local SQS', () => {
  const fixture = useIngressFixture();
  const { setup, cleanups, createQueue } = fixture;

  it('acknowledges both apps and tenants only with persisted exact bytes/headers and committed queued outbox plus opaque SQS message', async () => {
    const { database } = fixture;
    const { port, queue } = await setup();
    for (const binding of database.bindings) {
      const body = payload(binding);
      const response = await send(port, binding, body);
      expect(response.status).toBe(202);
      const saved = await database.query(
        `SELECT d.raw_body,d.retained_headers,d.signature_valid,d.installation_id,o.state,o.id FROM __SCHEMA__.webhook_deliveries d JOIN __SCHEMA__.webhook_outbox o ON o.delivery_id=d.id WHERE d.delivery_id=$1 AND d.app_slug=$2`,
        [response.id, binding.app],
      );
      expect(saved.rows).toHaveLength(1);
      expect(saved.rows[0]).toMatchObject({
        raw_body: body,
        signature_valid: true,
        installation_id: binding.installationId,
        state: 'queued',
        retained_headers: {
          'x-github-delivery': response.id,
          'x-github-event': 'pull_request',
          'content-type': 'application/json',
          'x-github-hook-id': '12',
        },
      });
      const messages = await queue.receive();
      expect(
        messages.some(
          (message) => message.body === JSON.stringify({ version: 1, id: saved.rows[0]!['id'] }),
        ),
      ).toBe(true);
      for (const message of messages)
        expect(Object.keys(JSON.parse(message.body) as object)).toEqual(['version', 'id']);
      expect((await send(port, binding, body, response.id)).status).toBe(202);
      expect(
        (await send(port, binding, Buffer.concat([body, Buffer.from(' ')]), response.id)).status,
      ).toBe(409);
    }
    const invalid = await send(port, database.bindings[0]!, undefined, undefined, 'wrong-key');
    expect(invalid.status).toBe(401);
    expect(
      (
        await database.query('SELECT id FROM __SCHEMA__.webhook_deliveries WHERE delivery_id=$1', [
          invalid.id,
        ])
      ).rows,
    ).toHaveLength(0);
    const sharedGuid = randomUUID();
    const review = database.bindings[0]!;
    const plannerForSameRepository = {
      ...database.bindings[1]!,
      githubRepositoryId: review.githubRepositoryId,
    };
    expect((await send(port, review, undefined, sharedGuid)).status).toBe(202);
    expect((await send(port, plannerForSameRepository, undefined, sharedGuid)).status).toBe(202);
    expect((await send(port, review, undefined, undefined, 'synthetic-old-review')).status).toBe(
      202,
    );
    expect((await send(port, review, undefined, undefined, secrets.planner)).status).toBe(401);
    const formBody = Buffer.from(
      new URLSearchParams({ payload: payload(review).toString('utf8') }).toString(),
    );
    const form = await send(
      port,
      review,
      formBody,
      undefined,
      secrets.review,
      'application/x-www-form-urlencoded',
    );
    expect(form.status).toBe(202);
    expect(
      (
        await database.query(
          'SELECT raw_body FROM __SCHEMA__.webhook_deliveries WHERE delivery_id=$1',
          [form.id],
        )
      ).rows,
    ).toEqual([{ raw_body: formBody }]);

    expect((await send(port, review, Buffer.from('{'))).status).toBe(400);
    const unknown = Buffer.from(JSON.stringify({ installation: { id: 999999 }, action: 'opened' }));
    const unknownResponse = await send(port, review, unknown);
    expect(unknownResponse.status).toBe(503);
    expect(
      (
        await database.query('SELECT id FROM __SCHEMA__.webhook_deliveries WHERE delivery_id=$1', [
          unknownResponse.id,
        ])
      ).rows,
    ).toHaveLength(0);
  }, 30_000);

  it('preserves recoverable pending work when the real service accepted a send but its response was lost', async () => {
    const { database } = fixture;
    const proxy = await proxyService(endpoint!, 'drop-once');
    cleanups.push(() => proxy.close());
    const { port, runtime, queue } = await setup(proxy.endpoint);
    const response = await send(port, database.bindings[0]!);
    expect(response.status).toBe(503);
    await proxy.sent;
    const pending = (
      await database.query(
        `SELECT o.id,o.state,o.last_outcome FROM __SCHEMA__.webhook_outbox o JOIN __SCHEMA__.webhook_deliveries d ON d.id=o.delivery_id WHERE d.delivery_id=$1`,
        [response.id],
      )
    ).rows[0]!;
    expect(pending).toMatchObject({ state: 'pending', last_outcome: 'unknown' });
    const first = await queue.receive();
    expect(first.some((message) => JSON.parse(message.body).id === pending['id'])).toBe(true);
    await delay(1100);
    expect(
      (
        await runtime.dispatcher.dispatchOnce({
          reference: { version: 1, id: String(pending['id']) },
        })
      ).queued,
    ).toBe(1);
    expect(
      (
        await database.query('SELECT state FROM __SCHEMA__.webhook_outbox WHERE id=$1', [
          pending['id'],
        ])
      ).rows,
    ).toEqual([{ state: 'queued' }]);
  }, 20_000);

  it('recovers a committed pending outbox after killing the HTTP process using a separate runnable dispatcher', async () => {
    const { database } = fixture;
    const queue = await createQueue();
    const env = { ...syntheticEnvironment(database, queue), TEST_PAUSE_AFTER_COMMIT: '1' };
    const child = fork(
      fileURLToPath(new URL('./support/ingress-process.ts', import.meta.url)),
      [],
      { env, execArgv: ['--import', tsxLoader], stdio: ['ignore', 'ignore', 'ignore', 'ipc'] },
    );
    cleanups.push(() => stopChild(child, 'SIGKILL'));
    const [message] = (await once(child, 'message')) as [{ port: number }];
    const committedMessage = once(child, 'message') as Promise<
      [{ committedReference: string; deliveryId: string }]
    >;
    const request = send(message.port, database.bindings[0]!);
    const [committed] = await committedMessage;
    const pending = await database.query(
      'SELECT id,state,attempts,lease_owner FROM __SCHEMA__.webhook_outbox WHERE id=$1',
      [committed.committedReference],
    );
    expect(pending.rows).toEqual([
      { id: committed.committedReference, state: 'pending', attempts: 0, lease_owner: null },
    ]);
    expect(await queue.receive()).toEqual([]);
    await stopChild(child, 'SIGKILL');
    expect((await request).status).toBe(0);
    const dispatcher = spawn(
      process.execPath,
      [
        '--import',
        tsxLoader,
        fileURLToPath(new URL('../src/dispatch-ingress.ts', import.meta.url)),
      ],
      {
        env: { ...env, INGRESS_QUEUE_URL: queue.queueUrl, INGRESS_LOCAL_ENDPOINT: endpoint! },
        stdio: 'ignore',
      },
    );
    cleanups.push(() => stopChild(dispatcher));
    await eventually(async () => {
      const state = (
        await database.query('SELECT state FROM __SCHEMA__.webhook_outbox WHERE id=$1', [
          pending.rows[0]!['id'],
        ])
      ).rows[0]?.['state'];
      return state === 'queued' ? true : undefined;
    }, 10_000);
    expect(
      (await queue.receive()).some(
        (message) => JSON.parse(message.body).id === committed.committedReference,
      ),
    ).toBe(true);
    expect(dispatcher.exitCode).toBeNull();
    await stopChild(dispatcher);
    expect(dispatcher.exitCode).toBe(0);
  }, 25_000);

  it('starts the actual API index from explicit fixture environment and commits a signed request before graceful exit', async () => {
    const { database } = fixture;
    const queue = await createQueue();
    const port = await unusedLoopbackPort();
    const child = spawn(
      process.execPath,
      ['--import', tsxLoader, fileURLToPath(new URL('../src/index.ts', import.meta.url))],
      { env: { ...syntheticEnvironment(database, queue), PORT: String(port) }, stdio: 'ignore' },
    );
    cleanups.push(() => stopChild(child));
    let startupOutcome = 'not_attempted';
    await eventually(async () => {
      if (child.exitCode !== null || child.signalCode !== null)
        throw new Error('Owned API entry process exited before readiness');
      try {
        const response = await fetch(`http://127.0.0.1:${port}/healthz`, {
          signal: AbortSignal.timeout(500),
        });
        const health = (await response.json()) as { service?: unknown; status?: unknown };
        const ready =
          response.ok && health.service === 'completetech-review-api' && health.status === 'ok';
        startupOutcome = ready ? 'ready' : 'unexpected_health_response';
        return ready ? true : undefined;
      } catch {
        startupOutcome = 'health_request_unavailable';
        return undefined;
      }
    }, 10_000).catch(() => {
      throw new Error(
        `Owned API entry readiness failed: ${startupOutcome}; exit=${child.exitCode}; signal=${child.signalCode}`,
      );
    });
    const response = await send(port, database.bindings[0]!);
    expect(response.status).toBe(202);
    const saved = await database.query(
      `SELECT o.id,o.state FROM __SCHEMA__.webhook_outbox o JOIN __SCHEMA__.webhook_deliveries d ON d.id=o.delivery_id WHERE d.delivery_id=$1`,
      [response.id],
    );
    expect(saved.rows).toHaveLength(1);
    expect(saved.rows[0]?.['state']).toBe('queued');
    expect(
      (await queue.receive()).some(
        (message) => JSON.parse(message.body).id === saved.rows[0]?.['id'],
      ),
    ).toBe(true);
    await stopChild(child);
    expect(child.exitCode).toBe(0);
  }, 20_000);

  it('accounts for every offer in the declared engineering reference at ten times sustained and burst rate', async () => {
    await exerciseReference(fixture);
  }, 130_000);
});
