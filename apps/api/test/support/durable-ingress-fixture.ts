import { createHmac, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { parseConfig } from '@ctr/config';
import type { OutboxDispatchEvent } from '@ctr/queue';
import type { IngressDatabaseEvent } from '@ctr/db';
import { afterEach, beforeAll, beforeEach } from 'vitest';
import { buildApp } from '../../src/app.js';
import { createDurableIngress } from '../../src/durable-ingress.js';

export const ingressIntegrationEnabled = process.env.CTR_INGRESS_INTEGRATION === '1';
export const endpoint = process.env.CTR_SQS_TEST_ENDPOINT;
if (ingressIntegrationEnabled && !endpoint)
  throw new Error('CTR_INGRESS_INTEGRATION requires a local SQS endpoint');
export const secrets = { review: 'synthetic-review-key', planner: 'synthetic-planner-key' };
type Binding = {
  app: 'review' | 'planner';
  appId: string;
  tenantId: string;
  installationId: string;
  githubInstallationId: string;
  githubRepositoryId: string;
};
export type Database = {
  schema: string;
  bindings: Binding[];
  tenantDatabaseUrl: string;
  metadataDatabaseUrl: string;
  query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  close(): Promise<void>;
};
export type LocalQueue = {
  queueUrl: string;
  receive(max?: number): Promise<Array<{ body: string; id: string }>>;
  drain(): Promise<string[]>;
  close(): Promise<void>;
};

// Helpers live with the packages that own the respective database/SDK dependencies.
const databaseHelperUrl = new URL(
  '../../../../packages/db/test/support/ingress-services.mjs',
  import.meta.url,
);
const queueHelperUrl = new URL(
  '../../../../packages/queue/test/support/local-sqs.mjs',
  import.meta.url,
);

export function payload(binding: Binding, bytes = 1024): Buffer {
  const value = {
    action: 'opened',
    installation: { id: Number(binding.githubInstallationId) },
    repository: { id: Number(binding.githubRepositoryId) },
    padding: '',
  };
  value.padding = 'x'.repeat(Math.max(0, bytes - Buffer.byteLength(JSON.stringify(value))));
  return Buffer.from(JSON.stringify(value));
}
export type ResponseResult = { status: number; latencyMs: number; id: string; code: string };
export function send(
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

export function useIngressFixture() {
  const cleanups: Array<() => Promise<unknown>> = [];
  let database: Database;
  let newQueue: (endpoint: string) => Promise<LocalQueue>;
  beforeAll(async () => {
    if (existsSync(fileURLToPath(new URL('../../../../.env', import.meta.url))))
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

  async function createQueue() {
    const queue = await newQueue(endpoint!);
    cleanups.push(() => queue.close());
    return queue;
  }

  async function setup(
    queueEndpoint = endpoint!,
    onDispatchEvent?: (event: Readonly<OutboxDispatchEvent>) => void,
    onIngressDatabaseEvent?: (event: Readonly<IngressDatabaseEvent>) => void,
  ) {
    const queue = await createQueue();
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

  return {
    get database() {
      return database;
    },
    cleanups,
    createQueue,
    setup,
  };
}
