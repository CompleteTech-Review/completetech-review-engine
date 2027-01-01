import { createServer } from 'node:http';
import { once } from 'node:events';
import type * as Database from '@ctr/db';
import type { ReviewExecutionReceipt, TenantDatabase } from '@ctr/db';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareReview } from '../src/activities.js';
import { createMockReviewExecutor, readMockWorkerConfiguration } from '../src/mock-execution.js';
import { startWorkerRuntimeTelemetry } from '../src/runtime-telemetry.js';

const seam = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('@ctr/db', async (importOriginal) => ({
  ...(await importOriginal<typeof Database>()),
  openReviewExecutionStore: () => ({ run: seam.run }),
}));

const tenantId = '11111111-2222-4333-8444-555555555555';
const runIds = {
  first: '66666666-7777-4888-8999-000000000001',
  second: '66666666-7777-4888-8999-000000000002',
  cancelled: '66666666-7777-4888-8999-000000000003',
  success: '66666666-7777-4888-8999-000000000004',
};
const canaries = [
  tenantId,
  ...Object.values(runIds),
  'overlap-canary-org/repository',
  'overlap-model-secret',
  'OVERLAP_PAYLOAD_CANARY',
  'OVERLAP_ERROR_CANARY',
  'OVERLAP_CREDENTIAL_CANARY',
  'c'.repeat(40),
];

const environment: NodeJS.ProcessEnv = {
  CTR_REVIEW_EXECUTION_MODE: 'mock',
  CTR_MOCK_TENANT_DATABASE_URL: 'postgres://user:OVERLAP_CREDENTIAL_CANARY@127.0.0.1/db',
  CTR_MOCK_TENANT_ID: tenantId,
};
const configuration = readMockWorkerConfiguration(environment)!;
const database = {} as TenantDatabase;

function preparedReview(runId: string, repository: string) {
  return prepareReview({
    tenantId,
    repository,
    pullRequestNumber: 913,
    headSha: 'c'.repeat(40),
    persistedRunId: runId,
  });
}

function receipt(
  runId: string,
  status: 'completed' | 'failed',
  replayed = false,
): ReviewExecutionReceipt {
  const outcome: ReviewExecutionReceipt['outcome'] =
    status === 'completed'
      ? { status: 'completed', decision: 'non_blocking', result: {}, publication: {} }
      : { status: 'failed', decision: 'incomplete', result: null, publication: null };
  return {
    runId,
    headSha: 'c'.repeat(40),
    inputDigest: '1'.repeat(64),
    configurationDigest: '2'.repeat(64),
    evidenceDigest: '3'.repeat(64),
    outcome,
    replayed,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface RequestCapture {
  path: string;
  headers: Record<string, unknown>;
  body: string;
}

async function startCollector() {
  const requests: RequestCapture[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      requests.push({
        path: request.url ?? '',
        headers: request.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{}');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Loopback collector did not bind');
  return {
    requests,
    url: `http://127.0.0.1:${address.port}`,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}

function exportedExecutionData(requests: readonly RequestCapture[]) {
  const counters: { outcome: string | undefined; value: number }[] = [];
  const durations: { outcome: string | undefined; count: number; sum: number }[] = [];
  const spans: { name: string; outcome: string | undefined; attributes: string[] }[] = [];
  for (const request of requests) {
    if (request.path === '/v1/metrics') {
      const payload = JSON.parse(request.body) as {
        resourceMetrics: {
          scopeMetrics: {
            metrics: {
              name: string;
              sum?: {
                dataPoints: {
                  attributes?: { key: string; value: { stringValue?: string } }[];
                  asInt?: string;
                  asDouble?: number;
                }[];
              };
              histogram?: {
                dataPoints: {
                  attributes?: { key: string; value: { stringValue?: string } }[];
                  count: string;
                  sum?: number;
                }[];
              };
            }[];
          }[];
        }[];
      };
      for (const resource of payload.resourceMetrics)
        for (const scope of resource.scopeMetrics)
          for (const metric of scope.metrics) {
            if (metric.name === 'ctr.runtime.execution.total' && metric.sum)
              for (const point of metric.sum.dataPoints)
                counters.push({
                  outcome: point.attributes?.find((attribute) => attribute.key === 'outcome')?.value
                    .stringValue,
                  value: Number(point.asInt ?? point.asDouble ?? 0),
                });
            if (metric.name === 'ctr.runtime.execution.duration' && metric.histogram)
              for (const point of metric.histogram.dataPoints)
                durations.push({
                  outcome: point.attributes?.find((attribute) => attribute.key === 'outcome')?.value
                    .stringValue,
                  count: Number(point.count),
                  sum: point.sum ?? 0,
                });
          }
    }
    if (request.path === '/v1/traces') {
      const payload = JSON.parse(request.body) as {
        resourceSpans: {
          scopeSpans: {
            spans: {
              name: string;
              attributes?: { key: string; value: { stringValue?: string } }[];
            }[];
          }[];
        }[];
      };
      for (const resource of payload.resourceSpans)
        for (const scope of resource.scopeSpans)
          for (const span of scope.spans)
            spans.push({
              name: span.name,
              outcome: span.attributes?.find((attribute) => attribute.key === 'outcome')?.value
                .stringValue,
              attributes: (span.attributes ?? []).map((attribute) => attribute.key),
            });
    }
  }
  return { counters, durations, spans };
}

afterEach(() => seam.run.mockReset());

describe('overlapping worker execution telemetry', () => {
  it('finishes overlapping receipts once with fixed outcomes, durations, and private exports', async () => {
    const collector = await startCollector();
    let telemetry: Awaited<ReturnType<typeof startWorkerRuntimeTelemetry>> | undefined;
    const firstGate = deferred<ReviewExecutionReceipt>();
    const secondGate = deferred<ReviewExecutionReceipt>();
    const firstEntered = deferred<void>();
    const secondEntered = deferred<void>();
    const cancellationEntered = deferred<void>();
    const cancellation = new AbortController();
    try {
      telemetry = await startWorkerRuntimeTelemetry({
        CTR_OBSERVABILITY_MODE: 'local_reference',
        CTR_OBSERVABILITY_COLLECTOR_URL: collector.url,
      });
      expect(telemetry.enabled).toBe(true);
      const executor = createMockReviewExecutor(
        configuration,
        database,
        undefined,
        undefined,
        undefined,
        telemetry.measurements,
      );
      seam.run.mockImplementation((input: { expectedRepository: string; signal: AbortSignal }) => {
        if (input.expectedRepository === 'overlap-first') {
          firstEntered.resolve();
          return firstGate.promise;
        }
        if (input.expectedRepository === 'overlap-second') {
          secondEntered.resolve();
          return secondGate.promise;
        }
        if (input.expectedRepository === 'overlap-cancelled') {
          cancellationEntered.resolve();
          return new Promise((_resolve, reject) => {
            input.signal.addEventListener('abort', () => reject(input.signal.reason), {
              once: true,
            });
          });
        }
        return Promise.resolve(receipt(runIds.success, 'completed'));
      });

      const first = executor.execute(await preparedReview(runIds.first, 'overlap-first'));
      const second = executor.execute(await preparedReview(runIds.second, 'overlap-second'));
      await Promise.all([firstEntered.promise, secondEntered.promise]);
      secondGate.resolve(receipt(runIds.second, 'failed'));
      expect((await second).status).toBe('failed');
      firstGate.resolve(receipt(runIds.first, 'completed'));
      expect((await first).status).toBe('completed');

      const replay = receipt(runIds.second, 'failed', true);
      seam.run.mockResolvedValueOnce(replay);
      const replayed = await executor.execute(
        await preparedReview(runIds.second, 'overlap-replay'),
      );
      expect(replayed.replayed).toBe(true);

      const cancelled = executor.execute(
        await preparedReview(runIds.cancelled, 'overlap-cancelled'),
        cancellation.signal,
      );
      await cancellationEntered.promise;
      seam.run.mockResolvedValueOnce(receipt(runIds.success, 'completed'));
      const succeeded = executor.execute(await preparedReview(runIds.success, 'overlap-success'));
      expect((await succeeded).status).toBe('completed');
      cancellation.abort(new Error('OVERLAP_ERROR_CANARY'));
      await expect(cancelled).rejects.toThrow('OVERLAP_ERROR_CANARY');

      expect(await telemetry.flush()).toBe(true);
      expect(await telemetry.shutdown()).toBe(true);
      const { counters, durations, spans } = exportedExecutionData(collector.requests);
      const expected = ['completed', 'failed', 'replayed', 'cancelled'];
      for (const outcome of expected) {
        expect(counters.filter((point) => point.outcome === outcome).at(-1)?.value).toBe(
          outcome === 'completed' ? 2 : 1,
        );
        const duration = durations.filter((point) => point.outcome === outcome).at(-1);
        expect(duration?.count).toBe(outcome === 'completed' ? 2 : 1);
        expect(Number.isFinite(duration?.sum)).toBe(true);
        expect(duration?.sum).toBeGreaterThanOrEqual(0);
      }
      expect(spans).toHaveLength(5);
      expect(spans.map((span) => span.outcome).sort()).toEqual(
        ['cancelled', 'completed', 'completed', 'failed', 'replayed'].sort(),
      );
      expect(spans.every((span) => span.name === 'ctr.review.execution')).toBe(true);
      expect(spans.every((span) => span.attributes.join(',') === 'outcome')).toBe(true);
      const exported = JSON.stringify(collector.requests);
      for (const canary of canaries) expect(exported).not.toContain(canary);
    } finally {
      firstGate.reject(new Error('test cleanup'));
      secondGate.reject(new Error('test cleanup'));
      cancellation.abort(new Error('test cleanup'));
      if (telemetry) await telemetry.shutdown();
      await collector.close();
    }
  });
});
