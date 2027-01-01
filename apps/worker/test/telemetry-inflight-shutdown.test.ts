import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import type * as Database from '@ctr/db';
import type { ReviewExecutionOutcome, ReviewExecutionReceipt, TenantDatabase } from '@ctr/db';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareReview } from '../src/activities.js';
import {
  createMockReviewExecutor,
  readMockWorkerConfiguration,
  type MockWorkerConfiguration,
} from '../src/mock-execution.js';
import {
  runWithWorkerRuntimeTelemetry,
  shutdownWorkerRuntimeTelemetry,
} from '../src/runtime-telemetry.js';

const seam = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('@ctr/db', async (importOriginal) => ({
  ...(await importOriginal<typeof Database>()),
  openReviewExecutionStore: () => ({ run: seam.run }),
}));

const fixtureTenantId = '11111111-2222-4333-8444-555555555555';
const fixtureRunId = '66666666-7777-4888-8999-000000000000';
const fixtureRepository = 'fixture-org/fixture-repo-inflight-999';
const fixturePullRequest = 482910;
const fixtureCredential = 'FIXTURE_CREDENTIAL_INFLIGHT_XYZ';
const fixturePayload = 'FIXTURE_PAYLOAD_CONTENT_INFLIGHT_ABC';
const fixtureModel = 'fixture-model-inflight-xyz';
const fixtureErrorMessage = 'FIXTURE_ERROR_MESSAGE_INFLIGHT_SECRET';
const fixtureHeadSha = 'c'.repeat(40);

const workerEnv: NodeJS.ProcessEnv = {
  CTR_REVIEW_EXECUTION_MODE: 'mock',
  CTR_MOCK_TENANT_DATABASE_URL: `postgres://fixture-user:${fixtureCredential}@127.0.0.1/fixture-db`,
  CTR_MOCK_TENANT_ID: fixtureTenantId,
};

const database = {} as TenantDatabase;

function workerConfiguration(): MockWorkerConfiguration {
  const base = readMockWorkerConfiguration(workerEnv)!;
  return {
    ...base,
    execution: {
      ...base.execution,
      model: fixtureModel as MockWorkerConfiguration['execution']['model'],
    },
  };
}

function fixtureReview() {
  return prepareReview({
    tenantId: fixtureTenantId,
    repository: fixtureRepository,
    pullRequestNumber: fixturePullRequest,
    headSha: fixtureHeadSha,
    persistedRunId: fixtureRunId,
  });
}

function makeReceipt(outcome: ReviewExecutionOutcome, replayed = false): ReviewExecutionReceipt {
  return {
    runId: fixtureRunId,
    headSha: fixtureHeadSha,
    inputDigest: '1'.repeat(64),
    configurationDigest: '2'.repeat(64),
    evidenceDigest: '3'.repeat(64),
    outcome,
    replayed,
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface CapturedRequest {
  readonly path: string;
  readonly headers: Record<string, unknown>;
  readonly body: string;
}

async function startLoopbackCollector() {
  const requests: CapturedRequest[] = [];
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
  if (!address || typeof address === 'string') {
    throw new Error('Loopback collector did not bind');
  }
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

interface OtlpAttribute {
  key: string;
  value: { stringValue?: string };
}

function extractMetrics(requests: readonly CapturedRequest[]) {
  const counters: { outcome: string | undefined; value: number }[] = [];
  const histograms: { outcome: string | undefined; count: number; sum: number | undefined }[] = [];
  for (const request of requests) {
    if (request.path !== '/v1/metrics') continue;
    const payload = JSON.parse(request.body) as {
      resourceMetrics: {
        scopeMetrics: {
          metrics: {
            name: string;
            sum?: {
              dataPoints: { attributes?: OtlpAttribute[]; asInt?: string; asDouble?: number }[];
            };
            histogram?: {
              dataPoints: { attributes?: OtlpAttribute[]; count: string; sum?: number }[];
            };
          }[];
        }[];
      }[];
    };
    for (const resourceMetric of payload.resourceMetrics) {
      for (const scopeMetric of resourceMetric.scopeMetrics) {
        for (const metric of scopeMetric.metrics) {
          if (metric.name === 'ctr.runtime.execution.total' && metric.sum) {
            for (const point of metric.sum.dataPoints) {
              const outcome = point.attributes?.find((a) => a.key === 'outcome')?.value.stringValue;
              counters.push({ outcome, value: Number(point.asInt ?? point.asDouble ?? 0) });
            }
          }
          if (metric.name === 'ctr.runtime.execution.duration' && metric.histogram) {
            for (const point of metric.histogram.dataPoints) {
              const outcome = point.attributes?.find((a) => a.key === 'outcome')?.value.stringValue;
              histograms.push({ outcome, count: Number(point.count), sum: point.sum });
            }
          }
        }
      }
    }
  }
  return { counters, histograms };
}

function extractSpans(requests: readonly CapturedRequest[]) {
  const spans: {
    serviceName: string | undefined;
    name: string;
    outcome: string | undefined;
    statusCode: number | undefined;
    attributes: OtlpAttribute[];
    events: unknown[];
  }[] = [];
  for (const request of requests) {
    if (request.path !== '/v1/traces') continue;
    const payload = JSON.parse(request.body) as {
      resourceSpans: {
        resource?: { attributes?: OtlpAttribute[] };
        scopeSpans: {
          spans: {
            name: string;
            attributes?: OtlpAttribute[];
            status?: { code?: number };
            events?: unknown[];
          }[];
        }[];
      }[];
    };
    for (const resourceSpan of payload.resourceSpans) {
      const serviceName = resourceSpan.resource?.attributes?.find((a) => a.key === 'service.name')
        ?.value.stringValue;
      for (const scopeSpan of resourceSpan.scopeSpans) {
        for (const span of scopeSpan.spans) {
          const attributes = span.attributes ?? [];
          spans.push({
            serviceName,
            name: span.name,
            outcome: attributes.find((a) => a.key === 'outcome')?.value.stringValue,
            statusCode: span.status?.code,
            attributes,
            events: span.events ?? [],
          });
        }
      }
    }
  }
  return spans;
}

function assertNoFixtureIdentifiers(requests: readonly CapturedRequest[]) {
  const serialized = JSON.stringify(requests);
  for (const fixtureValue of [
    fixtureTenantId,
    fixtureRunId,
    fixtureRepository,
    String(fixturePullRequest),
    fixtureModel,
    fixturePayload,
    fixtureCredential,
    fixtureErrorMessage,
    fixtureHeadSha,
  ]) {
    expect(serialized).not.toContain(fixtureValue);
  }
}

function assertSingleBoundedExport(
  requests: readonly CapturedRequest[],
  expectedOutcome: string,
  expectedStatusCode: number,
) {
  expect(requests.filter((r) => r.path === '/v1/traces')).toHaveLength(1);
  expect(requests.filter((r) => r.path === '/v1/metrics')).toHaveLength(1);
  expect(requests).toHaveLength(2);

  const spans = extractSpans(requests);
  expect(spans).toHaveLength(1);
  const [span] = spans;
  expect(span!.serviceName).toBe('ctr-worker');
  expect(span!.name).toBe('ctr.review.execution');
  expect(span!.outcome).toBe(expectedOutcome);
  expect(span!.statusCode).toBe(expectedStatusCode);
  expect(span!.attributes.map((a) => a.key)).toEqual(['outcome']);
  expect(span!.events).toHaveLength(0);

  const { counters, histograms } = extractMetrics(requests);
  expect(counters).toEqual([{ outcome: expectedOutcome, value: 1 }]);
  expect(histograms).toHaveLength(1);
  expect(histograms[0]!.outcome).toBe(expectedOutcome);
  expect(histograms[0]!.count).toBe(1);
  expect(histograms[0]!.sum).toBeGreaterThanOrEqual(0);
  expect(Number.isFinite(histograms[0]!.sum)).toBe(true);

  assertNoFixtureIdentifiers(requests);
}

afterEach(() => {
  seam.run.mockReset();
});

describe('worker telemetry shutdown during in-flight mock execution', () => {
  it('drains a committed blocking decision and exports completed exactly once before shutdown completes', async () => {
    const collector = await startLoopbackCollector();
    const signals = new EventEmitter();
    const warnings: string[] = [];
    const lifecycle: string[] = [];
    const storeEntered = createDeferred<void>();
    const storeResult = createDeferred<ReviewExecutionReceipt>();
    let observedRequestsDuringShutdown = 0;
    let observedResult:
      Awaited<ReturnType<ReturnType<typeof createMockReviewExecutor>['execute']>> | undefined;

    seam.run.mockImplementationOnce(async () => {
      lifecycle.push('store.entered');
      storeEntered.resolve();
      return storeResult.promise;
    });

    try {
      await runWithWorkerRuntimeTelemetry({
        env: {
          CTR_OBSERVABILITY_MODE: 'local_reference',
          CTR_OBSERVABILITY_COLLECTOR_URL: collector.url,
        },
        signals: signals as unknown as Pick<NodeJS.Process, 'once' | 'removeListener'>,
        warn: (message) => warnings.push(message),
        shutdownTelemetry: async (telemetry, warn) => {
          lifecycle.push('telemetry.shutdown.start');
          const ok = await shutdownWorkerRuntimeTelemetry(telemetry, warn);
          observedRequestsDuringShutdown = collector.requests.length;
          lifecycle.push('telemetry.shutdown.end');
          expect(ok).toBe(true);
          return ok;
        },
        run: async ({ telemetry, onShutdown }) => {
          expect(telemetry.enabled).toBe(true);
          const executor = createMockReviewExecutor(
            workerConfiguration(),
            database,
            undefined,
            undefined,
            undefined,
            telemetry.measurements,
          );
          const inFlight = executor.execute(await fixtureReview());
          onShutdown(() => {
            lifecycle.push('shutdown.requested');
            storeResult.resolve(
              makeReceipt({
                status: 'completed',
                decision: 'blocking',
                result: { summary: fixturePayload },
                publication: { body: fixturePayload },
              }),
            );
          });
          await storeEntered.promise;
          signals.emit('SIGTERM');
          observedResult = await inFlight;
          lifecycle.push('execution.settled');
        },
      });

      expect(observedResult).toMatchObject({
        status: 'completed',
        decision: 'blocking',
        headSha: fixtureHeadSha,
        persistedRunId: fixtureRunId,
        replayed: false,
      });
      expect(lifecycle).toEqual([
        'store.entered',
        'shutdown.requested',
        'execution.settled',
        'telemetry.shutdown.start',
        'telemetry.shutdown.end',
      ]);
      expect(observedRequestsDuringShutdown).toBe(2);
      expect(warnings).toHaveLength(0);
      expect(signals.listenerCount('SIGINT')).toBe(0);
      expect(signals.listenerCount('SIGTERM')).toBe(0);
      assertSingleBoundedExport(collector.requests, 'completed', 1);
    } finally {
      await collector.close();
    }
  });

  it('drains a cancelled in-flight execution, preserves the abort error, and exports cancelled once', async () => {
    const collector = await startLoopbackCollector();
    const signals = new EventEmitter();
    const warnings: string[] = [];
    const lifecycle: string[] = [];
    const storeEntered = createDeferred<void>();
    const storeResult = createDeferred<ReviewExecutionReceipt>();
    const controller = new AbortController();
    const abortError = new Error(fixtureErrorMessage);
    abortError.name = 'AbortError';
    let observedRequestsDuringShutdown = 0;

    seam.run.mockImplementationOnce(async () => {
      lifecycle.push('store.entered');
      storeEntered.resolve();
      return storeResult.promise;
    });

    try {
      await expect(
        runWithWorkerRuntimeTelemetry({
          env: {
            CTR_OBSERVABILITY_MODE: 'local_reference',
            CTR_OBSERVABILITY_COLLECTOR_URL: collector.url,
          },
          signals: signals as unknown as Pick<NodeJS.Process, 'once' | 'removeListener'>,
          warn: (message) => warnings.push(message),
          shutdownTelemetry: async (telemetry, warn) => {
            lifecycle.push('telemetry.shutdown.start');
            const ok = await shutdownWorkerRuntimeTelemetry(telemetry, warn);
            observedRequestsDuringShutdown = collector.requests.length;
            lifecycle.push('telemetry.shutdown.end');
            expect(ok).toBe(true);
            return ok;
          },
          run: async ({ telemetry, onShutdown }) => {
            const executor = createMockReviewExecutor(
              workerConfiguration(),
              database,
              undefined,
              undefined,
              undefined,
              telemetry.measurements,
            );
            const inFlight = executor.execute(await fixtureReview(), controller.signal);
            onShutdown(() => {
              lifecycle.push('shutdown.requested');
              controller.abort(abortError);
              storeResult.reject(abortError);
            });
            await storeEntered.promise;
            signals.emit('SIGINT');
            try {
              await inFlight;
            } finally {
              lifecycle.push('execution.settled');
            }
          },
        }),
      ).rejects.toBe(abortError);

      expect(lifecycle).toEqual([
        'store.entered',
        'shutdown.requested',
        'execution.settled',
        'telemetry.shutdown.start',
        'telemetry.shutdown.end',
      ]);
      expect(observedRequestsDuringShutdown).toBe(2);
      expect(warnings).toHaveLength(0);
      expect(signals.listenerCount('SIGINT')).toBe(0);
      expect(signals.listenerCount('SIGTERM')).toBe(0);
      assertSingleBoundedExport(collector.requests, 'cancelled', 2);
    } finally {
      await collector.close();
    }
  });

  it('drains a rejected store call, preserves the original failure, and exports failed once', async () => {
    const collector = await startLoopbackCollector();
    const signals = new EventEmitter();
    const warnings: string[] = [];
    const lifecycle: string[] = [];
    const storeEntered = createDeferred<void>();
    const storeResult = createDeferred<ReviewExecutionReceipt>();
    const originalError = new Error(fixtureErrorMessage);
    let observedRequestsDuringShutdown = 0;

    seam.run.mockImplementationOnce(async () => {
      lifecycle.push('store.entered');
      storeEntered.resolve();
      return storeResult.promise;
    });

    try {
      await expect(
        runWithWorkerRuntimeTelemetry({
          env: {
            CTR_OBSERVABILITY_MODE: 'local_reference',
            CTR_OBSERVABILITY_COLLECTOR_URL: collector.url,
          },
          signals: signals as unknown as Pick<NodeJS.Process, 'once' | 'removeListener'>,
          warn: (message) => warnings.push(message),
          shutdownTelemetry: async (telemetry, warn) => {
            lifecycle.push('telemetry.shutdown.start');
            const ok = await shutdownWorkerRuntimeTelemetry(telemetry, warn);
            observedRequestsDuringShutdown = collector.requests.length;
            lifecycle.push('telemetry.shutdown.end');
            expect(ok).toBe(true);
            return ok;
          },
          run: async ({ telemetry, onShutdown }) => {
            const executor = createMockReviewExecutor(
              workerConfiguration(),
              database,
              undefined,
              undefined,
              undefined,
              telemetry.measurements,
            );
            const inFlight = executor.execute(await fixtureReview());
            onShutdown(() => {
              lifecycle.push('shutdown.requested');
              storeResult.reject(originalError);
            });
            await storeEntered.promise;
            signals.emit('SIGTERM');
            try {
              await inFlight;
            } finally {
              lifecycle.push('execution.settled');
            }
          },
        }),
      ).rejects.toBe(originalError);

      expect(lifecycle).toEqual([
        'store.entered',
        'shutdown.requested',
        'execution.settled',
        'telemetry.shutdown.start',
        'telemetry.shutdown.end',
      ]);
      expect(observedRequestsDuringShutdown).toBe(2);
      expect(warnings).toHaveLength(0);
      expect(signals.listenerCount('SIGINT')).toBe(0);
      expect(signals.listenerCount('SIGTERM')).toBe(0);
      assertSingleBoundedExport(collector.requests, 'failed', 2);
    } finally {
      await collector.close();
    }
  });

  it('makes zero export requests in disabled mode while draining an in-flight execution', async () => {
    const collector = await startLoopbackCollector();
    const signals = new EventEmitter();
    const warnings: string[] = [];
    const storeEntered = createDeferred<void>();
    const storeResult = createDeferred<ReviewExecutionReceipt>();
    let observedResult:
      Awaited<ReturnType<ReturnType<typeof createMockReviewExecutor>['execute']>> | undefined;

    seam.run.mockImplementationOnce(async () => {
      storeEntered.resolve();
      return storeResult.promise;
    });

    try {
      await runWithWorkerRuntimeTelemetry({
        env: {
          CTR_OBSERVABILITY_MODE: 'disabled',
        },
        signals: signals as unknown as Pick<NodeJS.Process, 'once' | 'removeListener'>,
        warn: (message) => warnings.push(message),
        run: async ({ telemetry, onShutdown }) => {
          expect(telemetry.enabled).toBe(false);
          const executor = createMockReviewExecutor(
            workerConfiguration(),
            database,
            undefined,
            undefined,
            undefined,
            telemetry.measurements,
          );
          const inFlight = executor.execute(await fixtureReview());
          onShutdown(() => {
            storeResult.resolve(
              makeReceipt({
                status: 'completed',
                decision: 'blocking',
                result: { summary: fixturePayload },
                publication: { body: fixturePayload },
              }),
            );
          });
          await storeEntered.promise;
          signals.emit('SIGTERM');
          observedResult = await inFlight;
        },
      });

      expect(observedResult).toMatchObject({
        status: 'completed',
        decision: 'blocking',
        persistedRunId: fixtureRunId,
      });
      expect(collector.requests).toHaveLength(0);
      expect(warnings).toHaveLength(0);
      expect(signals.listenerCount('SIGINT')).toBe(0);
      expect(signals.listenerCount('SIGTERM')).toBe(0);
    } finally {
      await collector.close();
    }
  });
});
