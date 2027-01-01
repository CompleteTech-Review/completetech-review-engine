import { createServer } from 'node:http';
import { EventEmitter, once } from 'node:events';
import type * as Database from '@ctr/db';
import type { ReviewExecutionOutcome, ReviewExecutionReceipt, TenantDatabase } from '@ctr/db';
import type { RuntimeTelemetry } from '@ctr/observability';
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

const canaryTenantId = '11111111-2222-4333-8444-555555555555';
const canaryRunId = '66666666-7777-4888-8999-000000000000';
const canaryRepository = 'canary-org/canary-repo-secret-999';
const canaryPullRequest = 987654;
const canaryCredential = 'CANARY_CREDENTIAL_XYZ';
const canaryPayload = 'CANARY_PAYLOAD_CONTENT_ABC123';
const canaryModel = 'canary-model-secret-xyz';
const canaryError = 'CANARY_ERROR_MESSAGE_SECRET';
const headSha = 'b'.repeat(40);

const canaries = [
  canaryTenantId,
  canaryRunId,
  canaryRepository,
  String(canaryPullRequest),
  canaryModel,
  canaryPayload,
  canaryCredential,
  canaryError,
  headSha,
];

const mockEnvironment: NodeJS.ProcessEnv = {
  CTR_REVIEW_EXECUTION_MODE: 'mock',
  CTR_MOCK_TENANT_DATABASE_URL: `postgres://canary-user:${canaryCredential}@127.0.0.1/canary-db`,
  CTR_MOCK_TENANT_ID: canaryTenantId,
};

const database = {} as TenantDatabase;

function workerConfiguration(): MockWorkerConfiguration {
  const base = readMockWorkerConfiguration(mockEnvironment)!;
  return {
    ...base,
    execution: {
      ...base.execution,
      model: canaryModel as MockWorkerConfiguration['execution']['model'],
    },
  };
}

function preparedReview(overrides: Partial<Parameters<typeof prepareReview>[0]> = {}) {
  return prepareReview({
    tenantId: canaryTenantId,
    repository: canaryRepository,
    pullRequestNumber: canaryPullRequest,
    headSha,
    persistedRunId: canaryRunId,
    ...overrides,
  });
}

function makeReceipt(outcome: ReviewExecutionOutcome, replayed = false): ReviewExecutionReceipt {
  return {
    runId: canaryRunId,
    headSha,
    inputDigest: '1'.repeat(64),
    configurationDigest: '2'.repeat(64),
    evidenceDigest: '3'.repeat(64),
    outcome,
    replayed,
  };
}

interface CapturedRequest {
  readonly path: string;
  readonly headers: Record<string, unknown>;
  readonly body: string;
}

async function startLoopbackCollector(options: { status?: number } = {}) {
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
      response.writeHead(options.status ?? 200, { 'content-type': 'application/json' });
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

function extractExecutionMetrics(requests: readonly CapturedRequest[]) {
  const counters: { outcome: string | undefined; value: number; keys: string[] }[] = [];
  const histograms: {
    outcome: string | undefined;
    count: number;
    sum: number | undefined;
    keys: string[];
  }[] = [];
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
              const attrs = point.attributes ?? [];
              counters.push({
                outcome: attrs.find((a) => a.key === 'outcome')?.value.stringValue,
                value: Number(point.asInt ?? point.asDouble ?? 0),
                keys: attrs.map((a) => a.key),
              });
            }
          }
          if (metric.name === 'ctr.runtime.execution.duration' && metric.histogram) {
            for (const point of metric.histogram.dataPoints) {
              const attrs = point.attributes ?? [];
              histograms.push({
                outcome: attrs.find((a) => a.key === 'outcome')?.value.stringValue,
                count: Number(point.count),
                sum: point.sum,
                keys: attrs.map((a) => a.key),
              });
            }
          }
        }
      }
    }
  }
  return { counters, histograms };
}

function extractExecutionSpans(requests: readonly CapturedRequest[]) {
  const spans: {
    serviceName: string | undefined;
    name: string;
    outcome: string | undefined;
    keys: string[];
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
          }[];
        }[];
      }[];
    };
    for (const resourceSpan of payload.resourceSpans) {
      const serviceName = resourceSpan.resource?.attributes?.find((a) => a.key === 'service.name')
        ?.value.stringValue;
      for (const scopeSpan of resourceSpan.scopeSpans) {
        for (const span of scopeSpan.spans) {
          const attrs = span.attributes ?? [];
          spans.push({
            serviceName,
            name: span.name,
            outcome: attrs.find((a) => a.key === 'outcome')?.value.stringValue,
            keys: attrs.map((a) => a.key),
          });
        }
      }
    }
  }
  return spans;
}

function assertNoCanaries(requests: readonly CapturedRequest[]) {
  const serialized = JSON.stringify(requests);
  for (const canary of canaries) {
    expect(serialized).not.toContain(canary);
  }
}

function assertExpectedLifecycleTelemetry(
  requests: readonly CapturedRequest[],
  expectedOutcomes: readonly string[],
) {
  const { counters, histograms } = extractExecutionMetrics(requests);
  const spans = extractExecutionSpans(requests);

  const sortedExpected = [...expectedOutcomes].sort();
  expect(counters.map((c) => c.outcome).sort()).toEqual(sortedExpected);
  expect(histograms.map((h) => h.outcome).sort()).toEqual(sortedExpected);
  expect(spans.map((s) => s.outcome).sort()).toEqual(sortedExpected);

  for (const counter of counters) {
    expect(counter.keys).toEqual(['outcome']);
    expect(counter.value).toBe(1);
  }
  for (const histogram of histograms) {
    expect(histogram.keys).toEqual(['outcome']);
    expect(histogram.count).toBe(1);
    expect(histogram.sum).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(histogram.sum)).toBe(true);
  }
  for (const span of spans) {
    expect(span.serviceName).toBe('ctr-worker');
    expect(span.name).toBe('ctr.review.execution');
    expect(span.keys).toEqual(['outcome']);
  }

  assertNoCanaries(requests);
}

function asSignalTarget(emitter: EventEmitter) {
  return emitter as unknown as Pick<NodeJS.Process, 'once' | 'removeListener'>;
}

afterEach(() => {
  seam.run.mockReset();
});

describe('worker repeated lifecycle runtime telemetry export', () => {
  it('isolates enabled -> disabled -> enabled lifecycles across two loopback collectors', async () => {
    const collectorA = await startLoopbackCollector();
    const collectorB = await startLoopbackCollector();
    const warnings: string[] = [];
    const seenTelemetry: RuntimeTelemetry[] = [];
    try {
      // Lifecycle 1: enabled with collector A -> completed, replayed
      const signals1 = new EventEmitter();
      const shutdown1 = vi.fn(shutdownWorkerRuntimeTelemetry);
      await runWithWorkerRuntimeTelemetry({
        env: {
          CTR_OBSERVABILITY_MODE: 'local_reference',
          CTR_OBSERVABILITY_COLLECTOR_URL: collectorA.url,
        },
        signals: asSignalTarget(signals1),
        shutdownTelemetry: shutdown1,
        warn: (msg) => warnings.push(msg),
        run: async ({ telemetry }) => {
          seenTelemetry.push(telemetry);
          expect(telemetry.enabled).toBe(true);
          expect(signals1.listenerCount('SIGINT')).toBe(1);
          expect(signals1.listenerCount('SIGTERM')).toBe(1);

          const executor = createMockReviewExecutor(
            workerConfiguration(),
            database,
            undefined,
            undefined,
            undefined,
            telemetry.measurements,
          );
          seam.run.mockResolvedValueOnce(
            makeReceipt({
              status: 'completed',
              decision: 'non_blocking',
              result: { summary: canaryPayload },
              publication: { body: canaryPayload },
            }),
          );
          expect((await executor.execute(await preparedReview())).status).toBe('completed');

          seam.run.mockResolvedValueOnce(
            makeReceipt(
              { status: 'completed', decision: 'blocking', result: {}, publication: {} },
              true,
            ),
          );
          expect((await executor.execute(await preparedReview())).replayed).toBe(true);
        },
      });
      expect(shutdown1).toHaveBeenCalledTimes(1);
      expect(signals1.listenerCount('SIGINT')).toBe(0);
      expect(signals1.listenerCount('SIGTERM')).toBe(0);
      const collectorACountAfterFirst = collectorA.requests.length;
      expect(collectorACountAfterFirst).toBeGreaterThan(0);
      expect(collectorB.requests).toHaveLength(0);

      // Lifecycle 2: disabled -> failed, incomplete (sends nothing)
      const signals2 = new EventEmitter();
      const shutdown2 = vi.fn(shutdownWorkerRuntimeTelemetry);
      await runWithWorkerRuntimeTelemetry({
        env: {},
        signals: asSignalTarget(signals2),
        shutdownTelemetry: shutdown2,
        warn: (msg) => warnings.push(msg),
        run: async ({ telemetry }) => {
          seenTelemetry.push(telemetry);
          expect(telemetry.enabled).toBe(false);
          expect(signals2.listenerCount('SIGINT')).toBe(1);
          expect(signals2.listenerCount('SIGTERM')).toBe(1);

          const executor = createMockReviewExecutor(
            workerConfiguration(),
            database,
            undefined,
            undefined,
            undefined,
            telemetry.measurements,
          );
          seam.run.mockRejectedValueOnce(new Error(canaryError));
          await expect(executor.execute(await preparedReview())).rejects.toThrow(canaryError);

          seam.run.mockResolvedValueOnce(
            makeReceipt({
              status: 'timed_out',
              decision: 'incomplete',
              result: null,
              publication: null,
            }),
          );
          expect((await executor.execute(await preparedReview())).status).toBe('timed_out');
        },
      });
      expect(shutdown2).toHaveBeenCalledTimes(1);
      expect(signals2.listenerCount('SIGINT')).toBe(0);
      expect(signals2.listenerCount('SIGTERM')).toBe(0);
      expect(collectorA.requests).toHaveLength(collectorACountAfterFirst);
      expect(collectorB.requests).toHaveLength(0);

      // Lifecycle 3: enabled with collector B -> cancelled, completed
      const signals3 = new EventEmitter();
      const shutdown3 = vi.fn(shutdownWorkerRuntimeTelemetry);
      await runWithWorkerRuntimeTelemetry({
        env: {
          CTR_OBSERVABILITY_MODE: 'local_reference',
          CTR_OBSERVABILITY_COLLECTOR_URL: collectorB.url,
        },
        signals: asSignalTarget(signals3),
        shutdownTelemetry: shutdown3,
        warn: (msg) => warnings.push(msg),
        run: async ({ telemetry }) => {
          seenTelemetry.push(telemetry);
          expect(telemetry.enabled).toBe(true);
          expect(signals3.listenerCount('SIGINT')).toBe(1);
          expect(signals3.listenerCount('SIGTERM')).toBe(1);

          const executor = createMockReviewExecutor(
            workerConfiguration(),
            database,
            undefined,
            undefined,
            undefined,
            telemetry.measurements,
          );
          const controller = new AbortController();
          controller.abort(new Error(canaryError));
          seam.run.mockRejectedValueOnce(new Error(canaryError));
          await expect(executor.execute(await preparedReview(), controller.signal)).rejects.toThrow(
            canaryError,
          );

          seam.run.mockResolvedValueOnce(
            makeReceipt({
              status: 'completed',
              decision: 'non_blocking',
              result: { summary: canaryPayload },
              publication: {},
            }),
          );
          expect((await executor.execute(await preparedReview())).status).toBe('completed');
        },
      });
      expect(shutdown3).toHaveBeenCalledTimes(1);
      expect(signals3.listenerCount('SIGINT')).toBe(0);
      expect(signals3.listenerCount('SIGTERM')).toBe(0);

      const collectorBCountAfterThird = collectorB.requests.length;
      expect(collectorBCountAfterThird).toBeGreaterThan(0);

      // Confirm calling shutdown again on completed lifecycles does not double flush.
      expect(await seenTelemetry[0]!.shutdown()).toBe(true);
      expect(await seenTelemetry[1]!.shutdown()).toBe(true);
      expect(await seenTelemetry[2]!.shutdown()).toBe(true);
      expect(collectorA.requests).toHaveLength(collectorACountAfterFirst);
      expect(collectorB.requests).toHaveLength(collectorBCountAfterThird);

      expect(warnings).toEqual([]);
      assertExpectedLifecycleTelemetry(collectorA.requests, ['completed', 'replayed']);
      assertExpectedLifecycleTelemetry(collectorB.requests, ['cancelled', 'completed']);
    } finally {
      await collectorA.close();
      await collectorB.close();
    }
  });

  it('cleans up cleanly across an intervening worker startup failure', async () => {
    const collectorA = await startLoopbackCollector();
    const collectorB = await startLoopbackCollector();
    const warnings: string[] = [];
    try {
      // Lifecycle 1: enabled with collector A -> replayed
      const signals1 = new EventEmitter();
      const shutdown1 = vi.fn(shutdownWorkerRuntimeTelemetry);
      await runWithWorkerRuntimeTelemetry({
        env: {
          CTR_OBSERVABILITY_MODE: 'local_reference',
          CTR_OBSERVABILITY_COLLECTOR_URL: collectorA.url,
        },
        signals: asSignalTarget(signals1),
        shutdownTelemetry: shutdown1,
        warn: (msg) => warnings.push(msg),
        run: async ({ telemetry }) => {
          const executor = createMockReviewExecutor(
            workerConfiguration(),
            database,
            undefined,
            undefined,
            undefined,
            telemetry.measurements,
          );
          seam.run.mockResolvedValueOnce(
            makeReceipt(
              { status: 'completed', decision: 'non_blocking', result: {}, publication: {} },
              true,
            ),
          );
          expect((await executor.execute(await preparedReview())).replayed).toBe(true);
        },
      });
      expect(shutdown1).toHaveBeenCalledTimes(1);
      expect(signals1.listenerCount('SIGINT')).toBe(0);
      expect(signals1.listenerCount('SIGTERM')).toBe(0);
      const collectorAAfterFirst = collectorA.requests.length;

      // Lifecycle 2: enabled with collector B, fails during startup after one execution
      const signals2 = new EventEmitter();
      const shutdown2 = vi.fn(shutdownWorkerRuntimeTelemetry);
      await expect(
        runWithWorkerRuntimeTelemetry({
          env: {
            CTR_OBSERVABILITY_MODE: 'local_reference',
            CTR_OBSERVABILITY_COLLECTOR_URL: collectorB.url,
          },
          signals: asSignalTarget(signals2),
          shutdownTelemetry: shutdown2,
          warn: (msg) => warnings.push(msg),
          run: async ({ telemetry }) => {
            const executor = createMockReviewExecutor(
              workerConfiguration(),
              database,
              undefined,
              undefined,
              undefined,
              telemetry.measurements,
            );
            seam.run.mockRejectedValueOnce(new Error(canaryError));
            await expect(executor.execute(await preparedReview())).rejects.toThrow(canaryError);
            throw new Error(`startup failure: ${canaryCredential}`);
          },
        }),
      ).rejects.toThrow(`startup failure: ${canaryCredential}`);
      expect(shutdown2).toHaveBeenCalledTimes(1);
      expect(signals2.listenerCount('SIGINT')).toBe(0);
      expect(signals2.listenerCount('SIGTERM')).toBe(0);
      const collectorBAfterFailure = collectorB.requests.length;
      expect(collectorBAfterFailure).toBeGreaterThan(0);

      // Lifecycle 3: disabled interval sends nothing to either collector
      const signals3 = new EventEmitter();
      const shutdown3 = vi.fn(shutdownWorkerRuntimeTelemetry);
      await runWithWorkerRuntimeTelemetry({
        env: {},
        signals: asSignalTarget(signals3),
        shutdownTelemetry: shutdown3,
        warn: (msg) => warnings.push(msg),
        run: async ({ telemetry }) => {
          expect(telemetry.enabled).toBe(false);
          const executor = createMockReviewExecutor(
            workerConfiguration(),
            database,
            undefined,
            undefined,
            undefined,
            telemetry.measurements,
          );
          seam.run.mockResolvedValueOnce(
            makeReceipt({
              status: 'completed',
              decision: 'non_blocking',
              result: {},
              publication: {},
            }),
          );
          expect((await executor.execute(await preparedReview())).status).toBe('completed');
        },
      });
      expect(shutdown3).toHaveBeenCalledTimes(1);
      expect(signals3.listenerCount('SIGINT')).toBe(0);
      expect(signals3.listenerCount('SIGTERM')).toBe(0);
      expect(collectorA.requests).toHaveLength(collectorAAfterFirst);
      expect(collectorB.requests).toHaveLength(collectorBAfterFailure);

      // Lifecycle 4: enabled again with collector A -> cancelled
      const signals4 = new EventEmitter();
      const shutdown4 = vi.fn(shutdownWorkerRuntimeTelemetry);
      await runWithWorkerRuntimeTelemetry({
        env: {
          CTR_OBSERVABILITY_MODE: 'local_reference',
          CTR_OBSERVABILITY_COLLECTOR_URL: collectorA.url,
        },
        signals: asSignalTarget(signals4),
        shutdownTelemetry: shutdown4,
        warn: (msg) => warnings.push(msg),
        run: async ({ telemetry }) => {
          expect(telemetry.enabled).toBe(true);
          const executor = createMockReviewExecutor(
            workerConfiguration(),
            database,
            undefined,
            undefined,
            undefined,
            telemetry.measurements,
          );
          const controller = new AbortController();
          controller.abort();
          seam.run.mockRejectedValueOnce(new Error(canaryError));
          await expect(executor.execute(await preparedReview(), controller.signal)).rejects.toThrow(
            canaryError,
          );
        },
      });
      expect(shutdown4).toHaveBeenCalledTimes(1);
      expect(signals4.listenerCount('SIGINT')).toBe(0);
      expect(signals4.listenerCount('SIGTERM')).toBe(0);

      expect(warnings).toEqual([]);
      assertExpectedLifecycleTelemetry(collectorA.requests.slice(0, collectorAAfterFirst), [
        'replayed',
      ]);
      assertExpectedLifecycleTelemetry(collectorB.requests, ['failed']);
      assertExpectedLifecycleTelemetry(collectorA.requests.slice(collectorAAfterFirst), [
        'cancelled',
      ]);
    } finally {
      await collectorA.close();
      await collectorB.close();
    }
  });

  it('preserves business results when one collector refuses requests and isolates the next lifecycle', async () => {
    const refusingCollector = await startLoopbackCollector({ status: 500 });
    const healthyCollector = await startLoopbackCollector({ status: 200 });
    const warnings: string[] = [];
    try {
      // Lifecycle 1: refusing collector fails export but preserves completed execution result
      const signals1 = new EventEmitter();
      const shutdown1 = vi.fn(shutdownWorkerRuntimeTelemetry);
      let refusingTelemetry!: RuntimeTelemetry;
      await runWithWorkerRuntimeTelemetry({
        env: {
          CTR_OBSERVABILITY_MODE: 'local_reference',
          CTR_OBSERVABILITY_COLLECTOR_URL: refusingCollector.url,
        },
        signals: asSignalTarget(signals1),
        shutdownTelemetry: shutdown1,
        warn: (msg) => warnings.push(msg),
        run: async ({ telemetry }) => {
          refusingTelemetry = telemetry;
          const executor = createMockReviewExecutor(
            workerConfiguration(),
            database,
            undefined,
            undefined,
            undefined,
            telemetry.measurements,
          );
          seam.run.mockResolvedValueOnce(
            makeReceipt({
              status: 'completed',
              decision: 'non_blocking',
              result: { summary: canaryPayload },
              publication: {},
            }),
          );
          const result = await executor.execute(await preparedReview());
          expect(result.status).toBe('completed');
          expect(result.decision).toBe('non_blocking');
        },
      });
      expect(shutdown1).toHaveBeenCalledTimes(1);
      expect(signals1.listenerCount('SIGINT')).toBe(0);
      expect(signals1.listenerCount('SIGTERM')).toBe(0);
      expect(warnings).toEqual(['Worker telemetry export failed']);
      const refusingHealth = refusingTelemetry.health();
      expect(
        refusingHealth.traceExportFailures + refusingHealth.metricExportFailures,
      ).toBeGreaterThan(0);
      const refusingCount = refusingCollector.requests.length;
      expect(refusingCount).toBeGreaterThan(0);
      assertNoCanaries(refusingCollector.requests);
      expect(await refusingTelemetry.shutdown()).toBe(false);
      expect(refusingCollector.requests).toHaveLength(refusingCount);

      // Lifecycle 2: disabled interval sends nothing
      const signals2 = new EventEmitter();
      await runWithWorkerRuntimeTelemetry({
        env: {},
        signals: asSignalTarget(signals2),
        warn: (msg) => warnings.push(msg),
        run: async ({ telemetry }) => {
          expect(telemetry.enabled).toBe(false);
          const executor = createMockReviewExecutor(
            workerConfiguration(),
            database,
            undefined,
            undefined,
            undefined,
            telemetry.measurements,
          );
          seam.run.mockResolvedValueOnce(
            makeReceipt({
              status: 'completed',
              decision: 'non_blocking',
              result: {},
              publication: {},
            }),
          );
          expect((await executor.execute(await preparedReview())).status).toBe('completed');
        },
      });
      expect(signals2.listenerCount('SIGINT')).toBe(0);
      expect(signals2.listenerCount('SIGTERM')).toBe(0);
      expect(refusingCollector.requests).toHaveLength(refusingCount);
      expect(healthyCollector.requests).toHaveLength(0);

      // Lifecycle 3: healthy collector receives only its own lifecycle outcome
      const signals3 = new EventEmitter();
      const shutdown3 = vi.fn(shutdownWorkerRuntimeTelemetry);
      const warningsBeforeHealthy = warnings.length;
      await runWithWorkerRuntimeTelemetry({
        env: {
          CTR_OBSERVABILITY_MODE: 'local_reference',
          CTR_OBSERVABILITY_COLLECTOR_URL: healthyCollector.url,
        },
        signals: asSignalTarget(signals3),
        shutdownTelemetry: shutdown3,
        warn: (msg) => warnings.push(msg),
        run: async ({ telemetry }) => {
          const executor = createMockReviewExecutor(
            workerConfiguration(),
            database,
            undefined,
            undefined,
            undefined,
            telemetry.measurements,
          );
          seam.run.mockResolvedValueOnce(
            makeReceipt(
              { status: 'completed', decision: 'blocking', result: {}, publication: {} },
              true,
            ),
          );
          const result = await executor.execute(await preparedReview());
          expect(result.replayed).toBe(true);
        },
      });
      expect(shutdown3).toHaveBeenCalledTimes(1);
      expect(signals3.listenerCount('SIGINT')).toBe(0);
      expect(signals3.listenerCount('SIGTERM')).toBe(0);
      expect(warnings).toHaveLength(warningsBeforeHealthy);
      expect(refusingCollector.requests).toHaveLength(refusingCount);
      assertExpectedLifecycleTelemetry(healthyCollector.requests, ['replayed']);
    } finally {
      await refusingCollector.close();
      await healthyCollector.close();
    }
  });
});
