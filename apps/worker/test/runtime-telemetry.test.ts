import { createServer } from 'node:http';
import { once } from 'node:events';
import { EventEmitter } from 'node:events';
import type * as Database from '@ctr/db';
import type { ReviewExecutionOutcome, ReviewExecutionReceipt, TenantDatabase } from '@ctr/db';
import type { RuntimeMeasurements, RuntimeTelemetry } from '@ctr/observability';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareReview } from '../src/activities.js';
import {
  createMockReviewExecutor,
  readMockWorkerConfiguration,
  type MockWorkerConfiguration,
} from '../src/mock-execution.js';
import {
  beginSafeExecution,
  classifyExecutionError,
  classifyExecutionReceipt,
  createWorkerShutdownHandler,
  runWorkerUnlessShutdownRequested,
  runWithWorkerRuntimeTelemetry,
  shutdownWorkerRuntimeTelemetry,
  startWorkerRuntimeTelemetry,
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

const environment: NodeJS.ProcessEnv = {
  CTR_REVIEW_EXECUTION_MODE: 'mock',
  CTR_MOCK_TENANT_DATABASE_URL: `postgres://canary-user:${canaryCredential}@127.0.0.1/canary-db`,
  CTR_MOCK_TENANT_ID: canaryTenantId,
};

const database = {} as TenantDatabase;

function workerConfiguration(): MockWorkerConfiguration {
  const base = readMockWorkerConfiguration(environment)!;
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

async function startLoopbackCollector(options: { status?: number; hang?: boolean } = {}) {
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
      if (options.hang) return;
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

function extractExecutionSpans(requests: readonly CapturedRequest[]) {
  const spans: {
    serviceName: string | undefined;
    name: string;
    outcome: string | undefined;
    statusCode: number | undefined;
    attributes: OtlpAttribute[];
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
          });
        }
      }
    }
  }
  return spans;
}

afterEach(() => {
  seam.run.mockReset();
});

describe('worker execution outcome classification', () => {
  it.each([
    [
      makeReceipt({ status: 'completed', decision: 'non_blocking', result: {}, publication: {} }),
      'completed',
    ],
    [
      makeReceipt({ status: 'failed', decision: 'incomplete', result: null, publication: null }),
      'failed',
    ],
    [
      makeReceipt({ status: 'cancelled', decision: 'incomplete', result: null, publication: null }),
      'cancelled',
    ],
    [
      makeReceipt({
        status: 'incomplete',
        decision: 'incomplete',
        result: null,
        publication: null,
      }),
      'incomplete',
    ],
    [
      makeReceipt({ status: 'timed_out', decision: 'incomplete', result: null, publication: null }),
      'incomplete',
    ],
    [
      makeReceipt({ status: 'completed', decision: 'blocking', result: {}, publication: {} }, true),
      'replayed',
    ],
    [
      makeReceipt(
        { status: 'failed', decision: 'incomplete', result: null, publication: null },
        true,
      ),
      'replayed',
    ],
  ] as const)('classifies receipt %# as %s', (receipt, expected) => {
    expect(classifyExecutionReceipt(receipt)).toBe(expected);
  });

  it('classifies thrown errors using cancellation signal or error name', () => {
    const controller = new AbortController();
    expect(classifyExecutionError(new Error('boom'), controller.signal)).toBe('failed');

    const abortError = new Error('aborted');
    abortError.name = 'AbortError';
    expect(classifyExecutionError(abortError)).toBe('cancelled');

    const cancelError = new Error('cancelled');
    cancelError.name = 'CancelledError';
    expect(classifyExecutionError(cancelError)).toBe('cancelled');

    controller.abort(new Error('stop'));
    expect(classifyExecutionError(new Error('wrapped failure'), controller.signal)).toBe(
      'cancelled',
    );
  });

  it('finishes a safe execution handle at most once and isolates faults', () => {
    const finish = vi.fn(() => {
      throw new Error('exporter boom');
    });
    const handle = beginSafeExecution({
      beginHttp: () => ({ finish: () => undefined }),
      beginExecution: () => ({ finish }),
    });
    expect(() => handle.finish('completed')).not.toThrow();
    expect(() => handle.finish('failed')).not.toThrow();
    expect(finish).toHaveBeenCalledTimes(1);
    expect(finish).toHaveBeenCalledWith('completed');

    const broken = beginSafeExecution({
      beginHttp: () => ({ finish: () => undefined }),
      beginExecution: () => {
        throw new Error('start boom');
      },
    });
    expect(() => broken.finish('failed')).not.toThrow();
  });
});

describe('worker runtime telemetry with loopback OTLP receiver', () => {
  it('makes zero export requests in disabled default mode', async () => {
    const collector = await startLoopbackCollector();
    const telemetry = await startWorkerRuntimeTelemetry({});
    try {
      expect(telemetry.enabled).toBe(false);
      seam.run.mockResolvedValueOnce(
        makeReceipt({ status: 'completed', decision: 'non_blocking', result: {}, publication: {} }),
      );
      const executor = createMockReviewExecutor(
        workerConfiguration(),
        database,
        undefined,
        undefined,
        undefined,
        telemetry.measurements,
      );
      const result = await executor.execute(await preparedReview());
      expect(result.status).toBe('completed');
      expect(await telemetry.flush()).toBe(true);
      expect(await telemetry.shutdown()).toBe(true);
      expect(collector.requests).toHaveLength(0);
    } finally {
      await telemetry.shutdown();
      await collector.close();
    }
  });

  it('rejects ambient OTLP configuration in enabled mode before exporting', async () => {
    await expect(
      startWorkerRuntimeTelemetry({
        CTR_OBSERVABILITY_MODE: 'local_reference',
        CTR_OBSERVABILITY_COLLECTOR_URL: 'http://127.0.0.1:4318',
        OTEL_EXPORTER_OTLP_HEADERS: 'authorization=Bearer secret',
      }),
    ).rejects.toThrow('Observability configuration is invalid');
  });

  it('emits bounded metrics and spans once per confirmed execution without leaking canaries', async () => {
    const collector = await startLoopbackCollector();
    const telemetry = await startWorkerRuntimeTelemetry({
      CTR_OBSERVABILITY_MODE: 'local_reference',
      CTR_OBSERVABILITY_COLLECTOR_URL: collector.url,
    });
    try {
      expect(telemetry.enabled).toBe(true);
      const executor = createMockReviewExecutor(
        workerConfiguration(),
        database,
        undefined,
        undefined,
        undefined,
        telemetry.measurements,
      );

      // 1. Completed
      seam.run.mockResolvedValueOnce(
        makeReceipt({
          status: 'completed',
          decision: 'non_blocking',
          result: { summary: canaryPayload },
          publication: { body: canaryPayload },
        }),
      );
      const completed = await executor.execute(await preparedReview());
      expect(completed.status).toBe('completed');

      // 2. Replayed
      seam.run.mockResolvedValueOnce(
        makeReceipt(
          { status: 'completed', decision: 'blocking', result: {}, publication: {} },
          true,
        ),
      );
      const replayed = await executor.execute(await preparedReview());
      expect(replayed.replayed).toBe(true);

      // 3. Timed out -> bounded incomplete outcome
      seam.run.mockResolvedValueOnce(
        makeReceipt({
          status: 'timed_out',
          decision: 'incomplete',
          result: null,
          publication: null,
          reason: 'execution_timed_out',
        }),
      );
      const timedOut = await executor.execute(await preparedReview());
      expect(timedOut.status).toBe('timed_out');
      expect(timedOut.decision).toBe('incomplete');

      // 4. Cancelled via aborted caller signal
      const controller = new AbortController();
      controller.abort(new Error(canaryError));
      seam.run.mockRejectedValueOnce(new Error(canaryError));
      await expect(executor.execute(await preparedReview(), controller.signal)).rejects.toThrow(
        canaryError,
      );

      // 5. Failed via thrown error
      seam.run.mockRejectedValueOnce(new Error(canaryError));
      await expect(executor.execute(await preparedReview())).rejects.toThrow(canaryError);

      // 6. Refused binding check -> zero telemetry side effects
      await expect(
        executor.execute(
          await preparedReview({ tenantId: '99999999-9999-4999-8999-999999999999' }),
        ),
      ).rejects.toThrow('Mock review trusted run binding rejected');

      expect(await telemetry.flush()).toBe(true);
      expect(await telemetry.shutdown()).toBe(true);

      const { counters, histograms } = extractExecutionMetrics(collector.requests);
      const spans = extractExecutionSpans(collector.requests);

      // Metrics use cumulative temporality, so flush() and shutdown() each export
      // the full cumulative snapshot. Check the latest exported value per outcome.
      const expectedOutcomes = ['completed', 'replayed', 'incomplete', 'cancelled', 'failed'];
      for (const outcome of expectedOutcomes) {
        const counterPoints = counters.filter((c) => c.outcome === outcome);
        const histPoints = histograms.filter((h) => h.outcome === outcome);
        expect(counterPoints.length).toBeGreaterThan(0);
        expect(histPoints.length).toBeGreaterThan(0);
        expect(counterPoints.at(-1)!.value).toBe(1);
        expect(histPoints.at(-1)!.count).toBe(1);
        expect(histPoints.at(-1)!.sum).toBeGreaterThanOrEqual(0);
        expect(Number.isFinite(histPoints.at(-1)!.sum)).toBe(true);
      }

      // Exactly 5 spans (refused binding produced zero spans).
      expect(spans).toHaveLength(5);
      for (const span of spans) {
        expect(span.name).toBe('ctr.review.execution');
        expect(span.serviceName).toBe('ctr-worker');
        expect(span.attributes.map((a) => a.key)).toEqual(['outcome']);
      }
      expect(spans.map((s) => s.outcome).sort()).toEqual([...expectedOutcomes].sort());

      // Canary privacy assertions across every exported request body and header.
      const serialized = JSON.stringify(collector.requests);
      for (const canary of [
        canaryTenantId,
        canaryRunId,
        canaryRepository,
        String(canaryPullRequest),
        canaryModel,
        canaryPayload,
        canaryCredential,
        canaryError,
        headSha,
      ]) {
        expect(serialized).not.toContain(canary);
      }
    } finally {
      await telemetry.shutdown();
      await collector.close();
    }
  });

  it('isolates collector HTTP refusal without changing execution results', async () => {
    const collector = await startLoopbackCollector({ status: 500 });
    const telemetry = await startWorkerRuntimeTelemetry({
      CTR_OBSERVABILITY_MODE: 'local_reference',
      CTR_OBSERVABILITY_COLLECTOR_URL: collector.url,
    });
    try {
      seam.run.mockResolvedValueOnce(
        makeReceipt({ status: 'completed', decision: 'non_blocking', result: {}, publication: {} }),
      );
      const executor = createMockReviewExecutor(
        workerConfiguration(),
        database,
        undefined,
        undefined,
        undefined,
        telemetry.measurements,
      );
      const result = await executor.execute(await preparedReview());
      expect(result.status).toBe('completed');
      expect(await telemetry.shutdown()).toBe(false);
      const health = telemetry.health();
      expect(health.traceExportFailures + health.metricExportFailures).toBeGreaterThan(0);
      expect(collector.requests.length).toBeGreaterThan(0);
    } finally {
      await telemetry.shutdown();
      await collector.close();
    }
  });

  it('bounds collector timeout and preserves execution results', async () => {
    const collector = await startLoopbackCollector({ hang: true });
    const telemetry = await startWorkerRuntimeTelemetry({
      CTR_OBSERVABILITY_MODE: 'local_reference',
      CTR_OBSERVABILITY_COLLECTOR_URL: collector.url,
    });
    try {
      seam.run.mockResolvedValueOnce(
        makeReceipt({ status: 'completed', decision: 'non_blocking', result: {}, publication: {} }),
      );
      const executor = createMockReviewExecutor(
        workerConfiguration(),
        database,
        undefined,
        undefined,
        undefined,
        telemetry.measurements,
      );
      const result = await executor.execute(await preparedReview());
      expect(result.status).toBe('completed');
      const started = performance.now();
      expect(await telemetry.shutdown()).toBe(false);
      expect(performance.now() - started).toBeLessThan(6000);
    } finally {
      await telemetry.shutdown();
      await collector.close();
    }
  }, 10000);

  it('isolates throwing telemetry measurements without affecting execution outcomes', async () => {
    const throwingMeasurements: RuntimeMeasurements = {
      beginHttp: () => ({ finish: () => undefined }),
      beginExecution: () => ({
        finish: () => {
          throw new Error('finish failure');
        },
      }),
    };
    const executor = createMockReviewExecutor(
      workerConfiguration(),
      database,
      undefined,
      undefined,
      undefined,
      throwingMeasurements,
    );
    seam.run.mockResolvedValueOnce(
      makeReceipt({ status: 'completed', decision: 'non_blocking', result: {}, publication: {} }),
    );
    const ok = await executor.execute(await preparedReview());
    expect(ok.status).toBe('completed');

    seam.run.mockRejectedValueOnce(new Error('business failure'));
    await expect(executor.execute(await preparedReview())).rejects.toThrow('business failure');
  });
});

describe('worker runtime telemetry lifecycle', () => {
  it('cleans up telemetry on startup failure and removes signal listeners', async () => {
    const signals = new EventEmitter();
    const shutdown = vi.fn(async () => true);
    const fakeTelemetry = {
      enabled: true,
      shutdown,
    } as unknown as RuntimeTelemetry;

    await expect(
      runWithWorkerRuntimeTelemetry({
        signals: signals as unknown as Pick<NodeJS.Process, 'once' | 'removeListener'>,
        startTelemetry: async () => fakeTelemetry,
        run: async () => {
          throw new Error('temporal connect failed');
        },
      }),
    ).rejects.toThrow('temporal connect failed');

    expect(shutdown).toHaveBeenCalledTimes(1);
    expect(signals.listenerCount('SIGINT')).toBe(0);
    expect(signals.listenerCount('SIGTERM')).toBe(0);
  });

  it('shuts down the worker on SIGTERM before shutting down telemetry', async () => {
    const signals = new EventEmitter();
    const events: string[] = [];
    let releaseWorker!: () => void;
    const workerRunning = new Promise<void>((resolve) => {
      releaseWorker = resolve;
    });
    const fakeTelemetry = {
      enabled: true,
      shutdown: async () => {
        events.push('telemetry.shutdown');
        return true;
      },
    } as unknown as RuntimeTelemetry;

    const promise = runWithWorkerRuntimeTelemetry({
      signals: signals as unknown as Pick<NodeJS.Process, 'once' | 'removeListener'>,
      startTelemetry: async () => {
        events.push('telemetry.start');
        return fakeTelemetry;
      },
      run: async ({ onShutdown }) => {
        onShutdown(() => {
          events.push('worker.shutdown');
          releaseWorker();
        });
        signals.emit('SIGTERM');
        await workerRunning;
        events.push('worker.done');
      },
    });

    await promise;
    expect(events).toEqual([
      'telemetry.start',
      'worker.shutdown',
      'worker.done',
      'telemetry.shutdown',
    ]);
    expect(signals.listenerCount('SIGINT')).toBe(0);
    expect(signals.listenerCount('SIGTERM')).toBe(0);
  });

  it('invokes shutdown immediately if a signal arrived before worker creation finished', async () => {
    const signals = new EventEmitter();
    let state = 'INITIALIZED';
    const workerShutdown = vi.fn(() => {
      if (state !== 'RUNNING') throw new Error('worker is not running');
    });
    const shutdown = createWorkerShutdownHandler({
      getState: () => state,
      shutdown: workerShutdown,
    });
    const fakeTelemetry = {
      enabled: true,
      shutdown: async () => true,
    } as unknown as RuntimeTelemetry;

    await runWithWorkerRuntimeTelemetry({
      signals: signals as unknown as Pick<NodeJS.Process, 'once' | 'removeListener'>,
      startTelemetry: async () => {
        signals.emit('SIGINT');
        return fakeTelemetry;
      },
      run: async ({ onShutdown }) => {
        onShutdown(shutdown.handler);
        if (!shutdown.wasRequested()) state = 'RUNNING';
      },
    });

    expect(shutdown.wasRequested()).toBe(true);
    expect(workerShutdown).not.toHaveBeenCalled();
    const workerRun = vi.fn(async () => undefined);
    await runWorkerUnlessShutdownRequested({ run: workerRun }, shutdown.wasRequested);
    expect(workerRun).not.toHaveBeenCalled();
  });

  it('calls Temporal shutdown only after the worker is running', () => {
    let state = 'INITIALIZED';
    const workerShutdown = vi.fn(() => {
      if (state !== 'RUNNING') throw new Error('worker is not running');
    });
    const shutdown = createWorkerShutdownHandler({
      getState: () => state,
      shutdown: workerShutdown,
    });

    shutdown.handler();
    expect(shutdown.wasRequested()).toBe(true);
    expect(workerShutdown).not.toHaveBeenCalled();

    state = 'RUNNING';
    shutdown.handler();
    expect(workerShutdown).toHaveBeenCalledTimes(1);
  });

  it('emits only a fixed warning when telemetry shutdown fails or rejects', async () => {
    const warnings: string[] = [];
    const failing = {
      enabled: true,
      shutdown: async () => false,
    } as unknown as RuntimeTelemetry;
    expect(await shutdownWorkerRuntimeTelemetry(failing, (msg) => warnings.push(msg))).toBe(false);

    const rejecting = {
      enabled: true,
      shutdown: async () => {
        throw new Error(canaryCredential);
      },
    } as unknown as RuntimeTelemetry;
    expect(await shutdownWorkerRuntimeTelemetry(rejecting, (msg) => warnings.push(msg))).toBe(
      false,
    );

    expect(warnings).toEqual(['Worker telemetry export failed', 'Worker telemetry export failed']);
  });
});
