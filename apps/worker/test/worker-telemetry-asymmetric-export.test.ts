import { createServer } from 'node:http';
import { once } from 'node:events';
import type * as Database from '@ctr/db';
import type { ReviewExecutionOutcome, ReviewExecutionReceipt, TenantDatabase } from '@ctr/db';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareReview } from '../src/activities.js';
import { createMockReviewExecutor, readMockWorkerConfiguration } from '../src/mock-execution.js';
import { startWorkerRuntimeTelemetry } from '../src/runtime-telemetry.js';

const store = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('@ctr/db', async (importOriginal) => ({
  ...(await importOriginal<typeof Database>()),
  openReviewExecutionStore: () => ({ run: store.run }),
}));

const tenantId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const runId = '11111111-2222-4333-8444-555555555555';
const headSha = 'f'.repeat(40);
const repository = 'private-org/identity-canary';
const credential = 'OTLP_CREDENTIAL_CANARY';
const payloadCanary = 'OTLP_PAYLOAD_CANARY';
const pullRequestNumber = 83217;
const environment = {
  CTR_REVIEW_EXECUTION_MODE: 'mock',
  CTR_MOCK_TENANT_DATABASE_URL: `postgres://user:${credential}@127.0.0.1/db`,
  CTR_MOCK_TENANT_ID: tenantId,
};
const configuration = readMockWorkerConfiguration(environment)!;
const database = {} as TenantDatabase;

function receipt(outcome: ReviewExecutionOutcome, replayed = false): ReviewExecutionReceipt {
  return {
    runId,
    headSha,
    inputDigest: '1'.repeat(64),
    configurationDigest: '2'.repeat(64),
    evidenceDigest: '3'.repeat(64),
    outcome,
    replayed,
  };
}

async function startCollector(fail: 'traces' | 'metrics') {
  const requests: { path: string; status: number; body: string }[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const status = request.url === `/v1/${fail}` ? 503 : 200;
      requests.push({
        path: request.url ?? '',
        status,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end('{}');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('collector did not bind');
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

function metricOutcomes(requests: readonly { path: string; body: string }[]) {
  const outcomes: { outcome: string; value: number }[] = [];
  for (const request of requests.filter(({ path }) => path === '/v1/metrics')) {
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
          }[];
        }[];
      }[];
    };
    for (const resource of payload.resourceMetrics)
      for (const scope of resource.scopeMetrics)
        for (const metric of scope.metrics)
          if (metric.name === 'ctr.runtime.execution.total' && metric.sum)
            for (const point of metric.sum.dataPoints) {
              const outcome = point.attributes?.find(({ key }) => key === 'outcome')?.value
                .stringValue;
              if (outcome) outcomes.push({ outcome, value: Number(point.asInt ?? point.asDouble) });
            }
  }
  return outcomes;
}

function traceOutcomes(requests: readonly { path: string; status: number; body: string }[]) {
  const outcomes: string[] = [];
  for (const request of requests.filter(
    ({ path, status }) => path === '/v1/traces' && status === 200,
  )) {
    const payload = JSON.parse(request.body) as {
      resourceSpans: {
        scopeSpans: {
          spans: {
            attributes?: { key: string; value: { stringValue?: string } }[];
          }[];
        }[];
      }[];
    };
    for (const resource of payload.resourceSpans)
      for (const scope of resource.scopeSpans)
        for (const span of scope.spans) {
          const outcome = span.attributes?.find(({ key }) => key === 'outcome')?.value.stringValue;
          if (outcome) outcomes.push(outcome);
        }
  }
  return outcomes;
}

afterEach(() => store.run.mockReset());

describe('worker telemetry asymmetric OTLP export', () => {
  it.each([
    { failed: 'traces' as const, accepted: 'metrics' as const },
    { failed: 'metrics' as const, accepted: 'traces' as const },
  ])(
    'keeps execution receipts intact when $failed export is refused',
    async ({ failed, accepted }) => {
      const collector = await startCollector(failed);
      const telemetry = await startWorkerRuntimeTelemetry({
        CTR_OBSERVABILITY_MODE: 'local_reference',
        CTR_OBSERVABILITY_COLLECTOR_URL: collector.url,
      });
      const executor = createMockReviewExecutor(
        configuration,
        database,
        undefined,
        undefined,
        undefined,
        telemetry.measurements,
      );
      try {
        store.run
          .mockResolvedValueOnce(
            receipt({
              status: 'completed',
              decision: 'non_blocking',
              result: { summary: payloadCanary },
              publication: { body: payloadCanary },
            }),
          )
          .mockResolvedValueOnce(
            receipt(
              { status: 'completed', decision: 'blocking', result: {}, publication: {} },
              true,
            ),
          )
          .mockRejectedValueOnce(Object.assign(new Error(payloadCanary), { name: 'AbortError' }));

        const completed = await executor.execute(
          await prepareReview({
            tenantId,
            repository,
            pullRequestNumber,
            headSha,
            persistedRunId: runId,
          }),
        );
        const replayed = await executor.execute(
          await prepareReview({
            tenantId,
            repository,
            pullRequestNumber,
            headSha,
            persistedRunId: runId,
          }),
        );
        const cancelled = new AbortController();
        cancelled.abort();
        await expect(
          executor.execute(
            await prepareReview({
              tenantId,
              repository,
              pullRequestNumber,
              headSha,
              persistedRunId: runId,
            }),
            cancelled.signal,
          ),
        ).rejects.toThrow(payloadCanary);

        expect(completed).toMatchObject({ status: 'completed', replayed: false });
        expect(replayed).toMatchObject({ status: 'completed', replayed: true });
        expect(await telemetry.shutdown()).toBe(false);
        expect(
          telemetry.health()[failed === 'traces' ? 'traceExportFailures' : 'metricExportFailures'],
        ).toBeGreaterThan(0);
        expect(
          collector.requests.some(
            ({ path, status }) => path === `/v1/${accepted}` && status === 200,
          ),
        ).toBe(true);
        expect(
          collector.requests.some(({ path, status }) => path === `/v1/${failed}` && status === 503),
        ).toBe(true);

        if (accepted === 'metrics') {
          // OTLP metrics are cumulative: inspect the last snapshot, which must include
          // each measured execution once even after earlier flushes.
          const latest = new Map<string, number>();
          for (const point of metricOutcomes(collector.requests))
            latest.set(point.outcome, point.value);
          expect([...latest.keys()].sort()).toEqual(['cancelled', 'completed', 'replayed']);
          expect([...latest.values()]).toEqual([1, 1, 1]);
        } else {
          expect(traceOutcomes(collector.requests).sort()).toEqual([
            'cancelled',
            'completed',
            'replayed',
          ]);
        }
        const exported = JSON.stringify(collector.requests);
        for (const canary of [
          tenantId,
          runId,
          repository,
          String(pullRequestNumber),
          headSha,
          credential,
          payloadCanary,
        ])
          expect(exported).not.toContain(canary);
      } finally {
        await telemetry.shutdown();
        await collector.close();
      }
    },
  );

  it('keeps disabled mode free of export requests while completing the receipt', async () => {
    const collector = await startCollector('traces');
    const telemetry = await startWorkerRuntimeTelemetry({});
    try {
      store.run.mockResolvedValueOnce(
        receipt({ status: 'completed', decision: 'non_blocking', result: {}, publication: {} }),
      );
      const executor = createMockReviewExecutor(
        configuration,
        database,
        undefined,
        undefined,
        undefined,
        telemetry.measurements,
      );
      const result = await executor.execute(
        await prepareReview({
          tenantId,
          repository,
          pullRequestNumber,
          headSha,
          persistedRunId: runId,
        }),
      );
      expect(result.status).toBe('completed');
      expect(await telemetry.shutdown()).toBe(true);
      expect(collector.requests).toEqual([]);
    } finally {
      await telemetry.shutdown();
      await collector.close();
    }
  });
});
