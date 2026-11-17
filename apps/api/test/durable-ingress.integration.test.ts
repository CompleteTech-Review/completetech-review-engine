import { createHmac, randomUUID } from 'node:crypto';
import { fork, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import {
  checkpointQuery,
  classifyReceipts,
  writeReferenceCheckpoint,
} from './support/reference-checkpoint.js';
import { availableParallelism, totalmem } from 'node:os';
import { createServer, request as httpRequest } from 'node:http';
import { createServer as createTcpServer, type AddressInfo, type Socket } from 'node:net';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { parseConfig } from '@ctr/config';
import type { OutboxDispatchEvent } from '@ctr/queue';
import type { IngressDatabaseEvent } from '@ctr/db';
import { buildApp } from '../src/app.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDurableIngress } from '../src/durable-ingress.js';

const enabled = process.env.CTR_INGRESS_INTEGRATION === '1';
const endpoint = process.env.CTR_SQS_TEST_ENDPOINT;
if (enabled && !endpoint) throw new Error('CTR_INGRESS_INTEGRATION requires a local SQS endpoint');
const tsxLoader = import.meta.resolve('tsx');
const secrets = { review: 'synthetic-review-key', planner: 'synthetic-planner-key' };
type Binding = {
  app: 'review' | 'planner';
  appId: string;
  tenantId: string;
  installationId: string;
  githubInstallationId: string;
  githubRepositoryId: string;
};
type Database = {
  schema: string;
  bindings: Binding[];
  tenantDatabaseUrl: string;
  metadataDatabaseUrl: string;
  query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  close(): Promise<void>;
};
type LocalQueue = {
  queueUrl: string;
  receive(max?: number): Promise<Array<{ body: string; id: string }>>;
  drain(): Promise<string[]>;
  close(): Promise<void>;
};

// Helpers live with the packages that own the respective database/SDK dependencies.
const databaseHelperUrl = new URL(
  '../../../packages/db/test/support/ingress-services.mjs',
  import.meta.url,
);
const queueHelperUrl = new URL(
  '../../../packages/queue/test/support/local-sqs.mjs',
  import.meta.url,
);
const cleanups: Array<() => Promise<unknown>> = [];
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

function hostResourceContract() {
  const read = (path: string) => {
    try {
      return readFileSync(path, 'utf8').trim();
    } catch {
      return 'unavailable';
    }
  };
  return {
    availableParallelism: availableParallelism(),
    hostMemoryBytes: totalmem(),
    cpuAffinity:
      read('/proc/self/status').match(/^Cpus_allowed_list:\s*(.*)$/m)?.[1] ?? 'unavailable',
    cgroupCpuMax: read('/sys/fs/cgroup/cpu.max'),
    cgroupV1CpuQuota: read('/sys/fs/cgroup/cpu/cpu.cfs_quota_us'),
    cgroupMemoryMax: read('/sys/fs/cgroup/memory.max'),
    cpuRestriction: 'No CPU limit imposed by this harness; report host-visible settings only',
    memoryScope:
      'API/test process RSS only; PostgreSQL and LocalStack reside in separate processes',
  };
}

type StageAggregate = { count: number; totalMs: number; maxMs: number; histogram: number[] };
const STAGE_BUCKETS_MS = [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2000, 4000, 8000];
function aggregateStage(
  aggregates: Map<string, StageAggregate>,
  event: Readonly<OutboxDispatchEvent>,
) {
  const key = `${event.phase}:${event.outcome}:${event.reason ?? 'none'}`;
  const aggregate = aggregates.get(key) ?? {
    count: 0,
    totalMs: 0,
    maxMs: 0,
    histogram: Array.from({ length: STAGE_BUCKETS_MS.length + 1 }, () => 0),
  };
  aggregate.count++;
  aggregate.totalMs += event.durationMs;
  aggregate.maxMs = Math.max(aggregate.maxMs, event.durationMs);
  const bucket = STAGE_BUCKETS_MS.findIndex((edge) => event.durationMs <= edge);
  aggregate.histogram[bucket < 0 ? STAGE_BUCKETS_MS.length : bucket]!++;
  aggregates.set(key, aggregate);
}
function hostPressureSample() {
  const pressure: Record<string, number | null> = {};
  for (const kind of ['cpu', 'memory', 'io']) {
    let text = '';
    try {
      text = readFileSync(`/proc/pressure/${kind}`, 'utf8').slice(0, 4096);
    } catch {
      /* Unsupported hosts report missing values. */
    }
    for (const scope of ['some', 'full']) {
      const line = text.split('\n').find((candidate) => candidate.startsWith(`${scope} `));
      for (const field of ['avg10', 'total']) {
        const value = line?.match(new RegExp(`(?:^| )${field}=([0-9.]+)`))?.[1];
        pressure[`${kind}_${scope}_${field}`] = value === undefined ? null : Number(value);
      }
    }
  }
  return pressure;
}

function payload(binding: Binding, bytes = 1024): Buffer {
  const value = {
    action: 'opened',
    installation: { id: Number(binding.githubInstallationId) },
    repository: { id: Number(binding.githubRepositoryId) },
    padding: '',
  };
  value.padding = 'x'.repeat(Math.max(0, bytes - Buffer.byteLength(JSON.stringify(value))));
  return Buffer.from(JSON.stringify(value));
}
type ResponseResult = { status: number; latencyMs: number; id: string; code: string };
function send(
  port: number,
  binding: Binding,
  body = payload(binding),
  id: string = randomUUID(),
  key = secrets[binding.app],
  contentType = 'application/json',
) {
  const started = performance.now();
  return new Promise<ResponseResult>((resolve) => {
    const request = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: `/github/webhooks/${binding.app}`,
        method: 'POST',
        headers: {
          'content-type': contentType,
          'content-length': body.length,
          'x-github-delivery': id,
          'x-github-event': 'pull_request',
          'x-github-hook-id': '12',
          'x-hub-signature-256': `sha256=${createHmac('sha256', key).update(body).digest('hex')}`,
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        let bytes = 0;
        response.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes <= 512) chunks.push(chunk);
        });
        response.on('end', () => {
          let code = response.statusCode === 202 ? 'queued' : 'other';
          try {
            const error = (
              JSON.parse(Buffer.concat(chunks).toString('utf8')) as { error?: unknown }
            ).error;
            if (
              typeof error === 'string' &&
              [
                'webhook_unavailable',
                'webhook_overloaded',
                'rate_limited',
                'invalid_signature',
              ].includes(error)
            )
              code = error;
          } catch {
            /* Only fixed diagnostic classifications are retained. */
          }
          resolve({
            status: response.statusCode ?? 0,
            latencyMs: performance.now() - started,
            id,
            code,
          });
        });
        response.on('error', () =>
          resolve({ status: 0, latencyMs: performance.now() - started, id, code: 'transport' }),
        );
      },
    );
    request.on('error', () =>
      resolve({ status: 0, latencyMs: performance.now() - started, id, code: 'transport' }),
    );
    request.setTimeout(12_000, () => request.destroy());
    request.end(body);
  });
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
async function proxyService(upstream: string, behavior: 'drop-once' | 'delay-first-eight') {
  const destination = new URL(upstream);
  if (
    destination.protocol !== 'http:' ||
    !['127.0.0.1', '[::1]', 'localhost'].includes(destination.hostname) ||
    destination.username ||
    destination.password ||
    destination.search ||
    destination.hash ||
    destination.pathname !== '/'
  )
    throw new Error('Owned queue proxy requires a loopback root endpoint');
  let first = true;
  let reached!: () => void;
  const sent = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const sockets = new Set<Socket>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const stats = { successfulSends: 0, delayedResponses: 0, delayedResponseRecipientClosed: 0 };
  const server = createServer((request, response) => {
    // SQS JSON RPC uses POST /. Never resolve a client target against the upstream:
    // absolute-form or network-path targets must not select a different authority.
    if (request.method !== 'POST' || request.url !== '/') {
      response.writeHead(400, { Connection: 'close' });
      response.end();
      return;
    }
    const forwarded = httpRequest(
      destination,
      { method: 'POST', headers: { ...request.headers, host: destination.host } },
      (reply) => {
        const chunks: Buffer[] = [];
        let bytes = 0;
        reply.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 4096) {
            reply.destroy();
            response.destroy();
            return;
          }
          chunks.push(chunk);
        });
        reply.on('error', () => response.destroy());
        reply.on('end', () => {
          reached();
          const target = request.headers['x-amz-target'];
          const acceptedSend =
            typeof target === 'string' &&
            target.endsWith('.SendMessage') &&
            (reply.statusCode ?? 500) >= 200 &&
            (reply.statusCode ?? 500) < 300;
          if (acceptedSend) stats.successfulSends++;
          const deliver = () => {
            response.writeHead(reply.statusCode ?? 502, reply.headers);
            response.end(Buffer.concat(chunks));
          };
          if (behavior === 'drop-once' && first) {
            first = false;
            response.destroy();
            return;
          }
          if (behavior === 'delay-first-eight' && acceptedSend && stats.delayedResponses < 8) {
            stats.delayedResponses++;
            const timer = setTimeout(() => {
              timers.delete(timer);
              if (response.destroyed) stats.delayedResponseRecipientClosed++;
              else deliver();
            }, 2200);
            timers.add(timer);
            return;
          }
          deliver();
        });
      },
    );
    forwarded.on('error', () => response.destroy());
    request.pipe(forwarded);
  });
  server.maxConnections = 16;
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.setTimeout(10_000, () => socket.destroy());
    socket.once('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    sent,
    stats: () => ({ ...stats }),
    async close() {
      for (const timer of timers) clearTimeout(timer);
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}

describe('owned queue fault proxy boundary', () => {
  it('rejects client-selected targets while forwarding root JSON RPC to the fixed owned upstream', async () => {
    let upstreamRequests = 0;
    const upstream = createServer((request, response) => {
      upstreamRequests++;
      request.resume();
      response.end('{}');
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
    const proxy = await proxyService(origin, 'delay-first-eight');
    const send = (path: string) =>
      new Promise<number>((resolve, reject) => {
        const request = httpRequest(proxy.endpoint, { method: 'POST', path }, (reply) => {
          reply.resume();
          reply.once('end', () => resolve(reply.statusCode ?? 0));
        });
        request.once('error', reject);
        request.end('{}');
      });
    try {
      expect(await send(`${origin}/other-authority`)).toBe(400);
      expect(await send(`//127.0.0.1:${(upstream.address() as AddressInfo).port}/other`)).toBe(400);
      expect(await send('/other-path')).toBe(400);
      expect(upstreamRequests).toBe(0);
      expect(await send('/')).toBe(200);
      expect(upstreamRequests).toBe(1);
    } finally {
      await proxy.close();
      await new Promise<void>((resolve, reject) =>
        upstream.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });
});

describe.skipIf(!enabled)('joined signed HTTP / owned PostgreSQL / supported local SQS', () => {
  let database: Database;
  let newQueue: (endpoint: string) => Promise<LocalQueue>;
  beforeAll(async () => {
    if (existsSync(fileURLToPath(new URL('../../../.env', import.meta.url))))
      throw new Error(
        'Real ingress process tests require an isolated worktree without dotenv credentials',
      );
    const dbModule = (await import(databaseHelperUrl.href)) as {
      createIngressDatabaseFixture(): Promise<Database>;
    };
    const queueModule = (await import(queueHelperUrl.href)) as {
      createOwnedLocalQueue(endpoint: string): Promise<LocalQueue>;
    };
    createDatabase = dbModule.createIngressDatabaseFixture;
    newQueue = queueModule.createOwnedLocalQueue;
  }, 30_000);
  let createDatabase: () => Promise<Database>;
  beforeEach(async () => {
    // A failed recovery/load case must not leave pending rows in the next case's
    // acceptance evidence. Each case owns its server, roles and seeded bindings.
    database = await createDatabase();
  }, 30_000);
  afterEach(async () => {
    const failures: unknown[] = [];
    for (const cleanup of cleanups.splice(0).reverse()) {
      try {
        await cleanup();
      } catch (error) {
        failures.push(error);
      }
    }
    try {
      await database?.close();
    } catch (error) {
      failures.push(error);
    }
    if (failures.length) throw new AggregateError(failures, 'Owned ingress cleanup failed');
  });

  async function setup(
    queueEndpoint = endpoint!,
    onDispatchEvent?: (event: Readonly<OutboxDispatchEvent>) => void,
    onIngressDatabaseEvent?: (event: Readonly<IngressDatabaseEvent>) => void,
  ) {
    const queue = await newQueue(endpoint!);
    cleanups.push(() => queue.close());
    const queueUrl = new URL(queue.queueUrl);
    queueUrl.host = new URL(queueEndpoint).host;
    const runtime = createDurableIngress({
      mode: 'local-reference',
      ...(onDispatchEvent ? { onDispatchEvent } : {}),
      ...(onIngressDatabaseEvent ? { onIngressDatabaseEvent } : {}),
      tenantDatabaseUrl: database.tenantDatabaseUrl,
      metadataDatabaseUrl: database.metadataDatabaseUrl,
      schema: database.schema,
      appIds: { review: '101', planner: '202' },
      queue: { queueUrl: queueUrl.toString(), region: 'us-east-1', endpoint: queueEndpoint },
    });
    let server;
    try {
      server = buildApp({
        config: parseConfig({
          NODE_ENV: 'test',
          LOG_LEVEL: 'silent',
          GITHUB_WEBHOOK_SECRET: secrets.review,
          GITHUB_WEBHOOK_SECRET_PREVIOUS: 'synthetic-old-review',
          GITHUB_PLANNER_WEBHOOK_SECRET: secrets.planner,
        }),
        durableIngress: runtime,
      });
    } catch (error) {
      await runtime.close();
      throw error;
    }
    cleanups.push(() => server.close());
    await server.listen({ host: '127.0.0.1', port: 0 });
    return { queue, runtime, server, port: (server.server.address() as AddressInfo).port };
  }

  it('acknowledges both apps and tenants only with persisted exact bytes/headers and committed queued outbox plus opaque SQS message', async () => {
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
    const queue = await newQueue(endpoint!);
    cleanups.push(() => queue.close());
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
    const queue = await newQueue(endpoint!);
    cleanups.push(() => queue.close());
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

  async function exerciseReference(
    queueEndpoint = endpoint!,
    variant: 'direct' | 'finite-send-latency' = 'direct',
    proxyStats?: () => Record<string, number>,
  ) {
    const stageAggregates = new Map<string, StageAggregate>();
    const instrumentedPrefix = process.env.CTR_REFERENCE_DIAGNOSTIC_FILE;
    const failurePrefix = process.env.CTR_REFERENCE_FAILURE_FILE;
    const diagnosticPrefix = instrumentedPrefix ?? failurePrefix;
    const failureOnly = Boolean(failurePrefix && !instrumentedPrefix);
    if (diagnosticPrefix && !diagnosticPrefix.startsWith('/'))
      throw new Error('Diagnostic file must be absolute');
    const diagnosticPath = diagnosticPrefix ? `${diagnosticPrefix}.${variant}.json` : undefined;
    const completed: Array<{ index: number; status: number }> = [];
    let diagnosticRows: Array<Record<string, unknown>> | null = null;
    let invalidReferences: number | null = null;
    let duplicateReferences: number | null = null;
    let unexpectedReferences: number | null = null;
    let probeTermination: 'three_empty' | 'batch_bound' | 'unreported' | 'unavailable' | null =
      null;
    const checkpoint = (phase: string, receiptIds: Set<string> | null = null) => {
      if (!diagnosticPath) return;
      const byDelivery = new Map(
        (diagnosticRows ?? []).map((row) => [String(row['delivery_id']), row]),
      );
      const offers = completed.map(({ index, status }) => {
        const result = completedResults.get(index);
        const row = result ? byDelivery.get(result.id) : undefined;
        const reference = row ? String(row['id']) : null;
        const state = row?.['state'];
        return {
          index,
          status,
          row: diagnosticRows === null ? 'unknown' : row ? 'present' : 'missing',
          state: state === 'pending' || state === 'queued' ? state : null,
          receiptObserved: reference && receiptIds ? receiptIds.has(reference) : null,
        };
      });
      const indexes = (predicate: (offer: (typeof offers)[number]) => boolean) =>
        offers.filter(predicate).map((offer) => offer.index);
      writeReferenceCheckpoint(diagnosticPath, {
        version: 2,
        variant,
        phase,
        incomplete: true,
        truncated: probeTermination === 'unreported' ? null : probeTermination === 'batch_bound',
        probeTermination,
        completedCount: completed.length,
        unknownOfferCount: 1000 - completed.length,
        rowSnapshot: diagnosticRows === null ? 'unknown' : 'available',
        receiptProbe:
          phase === 'drain-unavailable'
            ? 'unavailable'
            : receiptIds === null
              ? 'unknown'
              : 'partial',
        offers,
        intersections: {
          missingRow: diagnosticRows === null ? null : indexes((o) => o.row === 'missing'),
          pendingMissing:
            receiptIds === null
              ? null
              : indexes((o) => o.state === 'pending' && o.receiptObserved === false),
          acceptedMissing:
            receiptIds === null
              ? null
              : indexes((o) => o.status === 202 && o.receiptObserved === false),
          unavailableMissing:
            receiptIds === null
              ? null
              : indexes((o) => o.status === 503 && o.receiptObserved === false),
        },
        invalidReferences,
        duplicateReferences,
        unexpectedReferences,
        databaseStages,
      });
    };
    const completedResults = new Map<number, ResponseResult>();
    let workloadFailed = false;

    const stageWindows: Array<Map<string, StageAggregate>> = [];
    let started = 0;
    let droppedStageWindows = 0;
    const databaseStages: Record<string, { count: number; totalMs: number; maxMs: number }> = {};
    if (instrumentedPrefix) checkpoint('initial');
    const databaseObserver = instrumentedPrefix
      ? (event: Readonly<IngressDatabaseEvent>) => {
          const key = `${event.stage}:${event.outcome}`;
          const aggregate = databaseStages[key] ?? { count: 0, totalMs: 0, maxMs: 0 };
          aggregate.count++;
          aggregate.totalMs += event.durationMs;
          aggregate.maxMs = Math.max(aggregate.maxMs, event.durationMs);
          databaseStages[key] = aggregate;
        }
      : undefined;
    const { port, queue } = await setup(
      queueEndpoint,
      (event) => {
        if (started === 0) return;
        aggregateStage(stageAggregates, event);
        const window = Math.floor((performance.now() - started) / 1000);
        if (window >= 128) {
          droppedStageWindows++;
          return;
        }
        const aggregates = stageWindows[window] ?? new Map<string, StageAggregate>();
        stageWindows[window] = aggregates;
        aggregateStage(aggregates, event);
      },
      databaseObserver,
    );
    const rssBefore = process.memoryUsage().rss;
    const cpu = process.cpuUsage();
    let peakRss = rssBefore;
    const sample = setInterval(() => {
      peakRss = Math.max(peakRss, process.memoryUsage().rss);
    }, 10);
    started = performance.now();
    const hostSamples: Array<{
      atMs: number;
      timerLagMs: number;
      rssBytes: number;
      cpuUserMicros: number;
      cpuSystemMicros: number;
      pressure: Record<string, number | null>;
    }> = [];
    let sampleTicks = 0;
    let droppedHostSamples = 0;
    const captureHost = () => {
      const usage = process.cpuUsage(cpu);
      const atMs = performance.now() - started;
      const captured = {
        atMs,
        timerLagMs: atMs - sampleTicks * 1000,
        rssBytes: process.memoryUsage().rss,
        cpuUserMicros: usage.user,
        cpuSystemMicros: usage.system,
        pressure: hostPressureSample(),
      };
      sampleTicks++;
      if (hostSamples.length < 128) hostSamples.push(captured);
      else droppedHostSamples++;
    };
    captureHost();
    const hostSampler = setInterval(captureHost, 1000);
    const offers = Array.from({ length: 1000 }, (_, index) => ({
      index,
      at: index < 40 ? index * 25 : 1000 + (index - 40) * 100,
      bytes: index >= 990 ? 1_048_576 : index >= 900 ? 65_536 : 1024,
      binding: database.bindings[(index % 10 < 8 ? 0 : 2) + (index % 2)]!,
    }));
    let results: Array<
      ResponseResult & { targetAtMs: number; actualOfferAtMs: number; offerLagMs: number }
    >;
    try {
      results = await Promise.all(
        offers.map(async (offer) => {
          await delay(Math.max(0, offer.at - (performance.now() - started)));
          const body = payload(offer.binding, offer.bytes);
          const actualOfferAtMs = performance.now() - started;
          const response = await send(port, offer.binding, body);
          if (instrumentedPrefix) {
            completedResults.set(offer.index, response);
            completed.push({ index: offer.index, status: response.status });
            if (
              !workloadFailed &&
              (completed.length % 25 === 0 || completed.length === offers.length)
            )
              checkpoint('workload');
          }
          return {
            ...response,
            targetAtMs: offer.at,
            actualOfferAtMs,
            offerLagMs: actualOfferAtMs - offer.at,
          };
        }),
      );
    } catch (error) {
      workloadFailed = true;
      if (instrumentedPrefix) checkpoint('workload-failed');
      throw error;
    } finally {
      clearInterval(sample);
      clearInterval(hostSampler);
    }
    const offeredCompletionMs = performance.now() - started;
    const offerLags = results.map((result) => result.offerLagMs).sort((a, b) => a - b);
    const latencies = results.map((result) => result.latencyMs).sort((a, b) => a - b);
    const statuses = results.reduce<Record<string, number>>((counts, result) => {
      counts[String(result.status)] = (counts[String(result.status)] ?? 0) + 1;
      return counts;
    }, {});
    const diagnosticQuery: Database['query'] = async (sql, values) => {
      return checkpointQuery(
        () => database.query(sql, values),
        () => {
          if (instrumentedPrefix) checkpoint('query-failure');
        },
      );
    };
    const queueLatency = await diagnosticQuery(
      `SELECT count(*)::integer AS queued_count, percentile_cont(0.99) WITHIN GROUP (ORDER BY extract(epoch FROM (o.queued_at-o.created_at))*1000) AS p99_queue_commit_ms, max(extract(epoch FROM (o.queued_at-o.created_at))*1000)::float AS max_queue_commit_ms FROM __SCHEMA__.webhook_outbox o JOIN __SCHEMA__.webhook_deliveries d ON d.id=o.delivery_id WHERE d.delivery_id=ANY($1::text[]) AND o.state='queued'`,
      [results.map((result) => result.id)],
    );
    const expectedRows = (
      await diagnosticQuery(
        `SELECT d.delivery_id,o.id,o.state FROM __SCHEMA__.webhook_outbox o JOIN __SCHEMA__.webhook_deliveries d ON d.id=o.delivery_id WHERE d.delivery_id=ANY($1::text[])`,
        [results.map((result) => result.id)],
      )
    ).rows;
    const expectedReferences = expectedRows.map((row) => String(row['id']));
    if (instrumentedPrefix) {
      diagnosticRows = expectedRows;
      checkpoint('before-drain');
    }
    let bodies: string[] = [];
    let receiptProbeUnavailable = false;
    try {
      if (!instrumentedPrefix) bodies = await queue.drain();
      else {
        const helperUrl = new URL(
          '../../../packages/queue/test/support/reference-diagnostic-drain.mjs',
          import.meta.url,
        );
        const helper = (await import(helperUrl.href)) as {
          diagnosticDrain(
            endpoint: string,
            queueUrl: string,
          ): Promise<{
            bodies: string[] | null;
            stats: {
              reason: 'three_empty' | 'batch_bound' | 'operation_error' | 'deadline_or_abort';
            };
          }>;
        };
        const observed = await helper.diagnosticDrain(endpoint!, queue.queueUrl);
        if (observed.bodies === null) {
          receiptProbeUnavailable = true;
          probeTermination = 'unavailable';
        } else {
          if (observed.stats.reason !== 'batch_bound' && observed.stats.reason !== 'three_empty')
            throw new Error('Invalid diagnostic probe termination');
          bodies = observed.bodies;
          probeTermination = observed.stats.reason;
        }
      }
    } catch {
      receiptProbeUnavailable = true;
      if (instrumentedPrefix) probeTermination = 'unavailable';
    }
    const references = new Set<string>();
    invalidReferences = 0;
    duplicateReferences = 0;
    for (const body of bodies) {
      try {
        const value = JSON.parse(body) as { version?: unknown; id?: unknown };
        if (
          Object.keys(value).length !== 2 ||
          value.version !== 1 ||
          typeof value.id !== 'string' ||
          !/^[a-f0-9-]{36}$/.test(value.id)
        )
          throw new Error();
        if (references.has(value.id)) duplicateReferences++;
        references.add(value.id);
      } catch {
        invalidReferences++;
      }
    }
    const classifyDiagnosticReceipts = () => {
      const deliveryToIndex = new Map(
        [...completedResults].map(([index, result]) => [result.id, index]),
      );
      const expected = new Map<string, number>();
      for (const row of diagnosticRows ?? []) {
        const index = deliveryToIndex.get(String(row['delivery_id']));
        if (index !== undefined) expected.set(String(row['id']), index);
      }
      const classified = classifyReceipts(bodies, expected);
      invalidReferences = classified.invalid;
      duplicateReferences = classified.duplicate;
      unexpectedReferences = classified.unexpected;
    };
    if (instrumentedPrefix && !receiptProbeUnavailable) classifyDiagnosticReceipts();
    if (receiptProbeUnavailable) {
      invalidReferences = null;
      duplicateReferences = null;
    }
    if (instrumentedPrefix)
      checkpoint(
        receiptProbeUnavailable ? 'drain-unavailable' : 'after-drain',
        receiptProbeUnavailable ? null : references,
      );
    const expectedReferenceSet = new Set(expectedReferences);
    const receiptEvidence = receiptProbeUnavailable
      ? {
          probe: 'unavailable',
          messageCount: null,
          uniqueReferences: null,
          invalidReferences: null,
          missingExpected: null,
          unexpectedReferences: null,
        }
      : {
          probe: 'ok',
          messageCount: bodies.length,
          uniqueReferences: references.size,
          invalidReferences,
          missingExpected: expectedReferences.filter((id) => !references.has(id)).length,
          unexpectedReferences: [...references].filter((id) => !expectedReferenceSet.has(id))
            .length,
        };
    const elapsed = performance.now() - started;
    const cpuUsed = process.cpuUsage(cpu);
    const pending = await database.query(
      `SELECT count(*)::integer AS pending,COALESCE(max(extract(epoch FROM clock_timestamp()-created_at)),0)::float AS oldest_seconds FROM __SCHEMA__.webhook_outbox WHERE state='pending'`,
    );
    const pendingClassification = await database.query(
      `SELECT attempts,last_outcome,count(*)::integer AS count FROM __SCHEMA__.webhook_outbox WHERE state='pending' GROUP BY attempts,last_outcome ORDER BY attempts,last_outcome`,
    );
    console.info(
      JSON.stringify({
        profile: 'engineering-reference-not-production-demand',
        variant,
        proxyStats: proxyStats?.(),
        resources: hostResourceContract(),
        durableQueueCommitLatency: queueLatency.rows[0],
        receiptEvidence,
        offered: offers.length,
        offeredCompletionMs,
        statuses,
        offerLagMs: {
          p50: offerLags[499],
          p95: offerLags[949],
          p99: offerLags[989],
          max: offerLags.at(-1),
        },
        hostSamples,
        droppedHostSamples,
        stageHistogramUpperBoundsMs: [...STAGE_BUCKETS_MS, 'infinity'],
        stageAggregates: Object.fromEntries(stageAggregates),
        stageWindows: stageWindows.map((aggregates, index) => ({
          second: index,
          stages: Object.fromEntries(aggregates),
        })),
        droppedStageWindows,
        failedOffers: results.flatMap((result, index) =>
          result.status === 202
            ? []
            : [
                {
                  index,
                  status: result.status,
                  code: result.code,
                  latencyMs: result.latencyMs,
                  targetAtMs: result.targetAtMs,
                  actualOfferAtMs: result.actualOfferAtMs,
                  offerLagMs: result.offerLagMs,
                },
              ],
        ),
        pendingClassification: pendingClassification.rows,
        elapsedMs: elapsed,
        p50Ms: latencies[499],
        p95Ms: latencies[949],
        p99Ms: latencies[989],
        maxMs: latencies.at(-1),
        peakRssBytes: peakRss,
        rssBeforeBytes: rssBefore,
        cpuUserMicros: cpuUsed.user,
        cpuSystemMicros: cpuUsed.system,
        pending: pending.rows[0],
        topology:
          'one API process / owned PostgreSQL16 / supported LocalStack host / loopback / shared sender / 80:20 tenant skew',
        bodyCounts: { '1024': 900, '65536': 90, '1048576': 10 },
        sustainedOfferedPerSecond: 10,
        burstOfferedOverOneSecond: 40,
      }),
    );
    try {
      expect(stageAggregates.size).toBeGreaterThan(0);
      expect(receiptEvidence).toMatchObject({
        probe: 'ok',
        uniqueReferences: 1000,
        invalidReferences: 0,
        missingExpected: 0,
        unexpectedReferences: 0,
      });
      expect(queueLatency.rows[0]?.['queued_count']).toBe(1000);
      expect(stageAggregates.get('send:ok:none')?.count).toBe(1000);
      expect(stageAggregates.get('confirm:ok:none')?.count).toBe(1000);
      expect(results).toHaveLength(1000);
      expect(statuses).toEqual({ '202': 1000 });
      expect(latencies.at(-1)).toBeLessThan(10_000);
      expect(pending.rows[0]?.['pending']).toBe(0);
    } catch (error) {
      // The gating run uses the ordinary drain and collects evidence only after an assertion fails.
      if (failureOnly) {
        try {
          for (const [index, result] of results.entries()) {
            completedResults.set(index, result);
            completed.push({ index, status: result.status });
          }
          diagnosticRows = expectedRows;
          probeTermination = receiptProbeUnavailable ? 'unavailable' : 'unreported';
          if (!receiptProbeUnavailable) classifyDiagnosticReceipts();
          checkpoint(
            receiptProbeUnavailable ? 'drain-unavailable' : 'after-drain',
            receiptProbeUnavailable ? null : references,
          );
        } catch {
          console.info('Reference failure checkpoint unavailable');
        }
      }
      throw error;
    }
  }
  it('accounts for every offer in the declared engineering reference at ten times sustained and burst rate', async () => {
    await exerciseReference();
  }, 130_000);
  it('absorbs a finite real SQS response latency episode while accepting every unchanged engineering reference offer', async () => {
    const proxy = await proxyService(endpoint!, 'delay-first-eight');
    cleanups.push(() => proxy.close());
    await exerciseReference(proxy.endpoint, 'finite-send-latency', proxy.stats);
    expect(proxy.stats().delayedResponses).toBe(8);
  }, 130_000);
});
