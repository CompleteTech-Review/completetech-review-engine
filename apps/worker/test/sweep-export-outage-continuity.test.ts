import { createServer } from 'node:http';
import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import { createSweepReporter } from '@ctr/observability';
import { createOpenPrSweep, type SweepHead, type SweepInstallation } from '../src/open-pr-sweep.js';
import { startWorkerRuntimeTelemetry } from '../src/runtime-telemetry.js';

interface RecordedRequest {
  readonly path: string;
  readonly status: number;
  readonly headers: Record<string, unknown>;
  readonly body: string;
}

interface OtlpMetricPayload {
  resourceMetrics: {
    resource?: {
      attributes?: { key: string; value: { stringValue?: string } }[];
    };
    scopeMetrics: {
      scope: { name: string };
      metrics: {
        name: string;
        unit?: string;
        histogram?: {
          dataPoints: {
            attributes?: { key: string; value: { stringValue?: string } }[];
            count: string;
            sum?: number;
            explicitBounds: number[];
            bucketCounts: string[];
          }[];
        };
      }[];
    }[];
  }[];
}

async function startLoopbackCollector(initialStatus = 200) {
  let responseStatus = initialStatus;
  const requests: RecordedRequest[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const status = responseStatus;
      requests.push({
        path: request.url ?? '',
        status,
        headers: request.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end('{}');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('collector did not bind');
  }
  return {
    requests,
    url: `http://127.0.0.1:${address.port}`,
    setStatus(status: number) {
      responseStatus = status;
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}

function extractRecoveryMetrics(requests: readonly RecordedRequest[]) {
  return requests
    .filter((request) => request.path === '/v1/metrics')
    .flatMap((request) => {
      const payload = JSON.parse(request.body) as OtlpMetricPayload;
      return payload.resourceMetrics.flatMap((resource) =>
        resource.scopeMetrics.flatMap((scope) =>
          scope.metrics
            .filter((metric) => metric.name === 'ctr.recovery.sweep.missed_pull_requests')
            .map((metric) => ({
              status: request.status,
              resourceAttributes: resource.resource?.attributes ?? [],
              scope: scope.scope.name,
              metric,
            })),
        ),
      );
    });
}

function expectFixedDimensionsAndNoRepoData(
  requests: readonly RecordedRequest[],
  canaries: readonly string[],
) {
  const serialized = JSON.stringify(requests);
  for (const canary of canaries) {
    expect(serialized).not.toContain(canary);
  }
  const metrics = extractRecoveryMetrics(requests);
  expect(metrics.length).toBeGreaterThanOrEqual(1);
  for (const entry of metrics) {
    expect(entry.scope).toBe('ctr-runtime');
    expect(entry.metric.unit).toBe('{pull_request}');
    expect(entry.resourceAttributes.map(({ key, value }) => [key, value.stringValue])).toEqual(
      expect.arrayContaining([
        ['service.name', 'ctr-worker'],
        ['service.version', '0.0.0'],
      ]),
    );
    expect(entry.metric.histogram?.dataPoints).toHaveLength(1);
    expect(entry.metric.histogram?.dataPoints[0]?.attributes ?? []).toEqual([]);
  }
}

const CANARY_INSTALLATION: SweepInstallation = {
  tenantId: 'tenant-canary-01',
  installationId: 'installation-canary-01',
};

const CANARY_REPO = 'repository-canary-01';
const makeHead = (pullNumber: number, char: string): SweepHead => ({
  repositoryId: CANARY_REPO,
  pullNumber,
  headSha: char.repeat(40),
});

describe('sweep export outage continuity', () => {
  it('alerts on consecutive positive sweeps across a metric flush outage and exports later counts', async () => {
    const collector = await startLoopbackCollector(200);
    const telemetry = await startWorkerRuntimeTelemetry({
      CTR_OBSERVABILITY_MODE: 'local_reference',
      CTR_OBSERVABILITY_COLLECTOR_URL: collector.url,
    });
    try {
      const sweepHeads: SweepHead[][] = [
        [makeHead(1, 'a'), makeHead(2, 'b'), makeHead(3, 'c')],
        [makeHead(4, 'd'), makeHead(5, 'e'), makeHead(6, 'f')],
      ];
      let sweepIndex = 0;
      const sweep = createOpenPrSweep({
        async *installations() {
          yield CANARY_INSTALLATION;
        },
        async *openHeads() {
          for (const head of sweepHeads[sweepIndex] ?? []) {
            yield head;
          }
        },
        async enqueue(_installation, head) {
          return head.pullNumber === 3 ? 'reused' : 'admitted';
        },
      });
      const alerts: number[] = [];
      const report = createSweepReporter(telemetry.measurements, (event) => {
        alerts.push(event.missedPullRequests);
      });

      // First complete positive sweep: 2 admitted, 1 reused, 0 failed.
      const firstResult = await sweep.run();
      expect(firstResult).toEqual({ admitted: 2, reused: 1, failed: 0 });
      await report(firstResult);
      expect(alerts).toEqual([]);

      // Force metric flush failure between the two positive sweeps.
      collector.setStatus(400);
      expect(await telemetry.flush()).toBe(false);
      expect(telemetry.health()).toEqual({
        invalidMeasurements: 0,
        traceExportFailures: 0,
        metricExportFailures: 1,
      });
      expect(collector.requests.some((r) => r.path === '/v1/metrics' && r.status === 400)).toBe(
        true,
      );

      // Restore collector and run the second complete positive sweep: 3 admitted, 0 failed.
      collector.setStatus(200);
      sweepIndex = 1;
      const secondResult = await sweep.run();
      expect(secondResult).toEqual({ admitted: 3, reused: 0, failed: 0 });
      await report(secondResult);
      expect(alerts).toEqual([3]);

      // Export later counts to the restored collector.
      // Observed limit: flush() keeps returning false because metricExportFailures is cumulative.
      expect(await telemetry.flush()).toBe(false);
      expect(telemetry.health()).toEqual({
        invalidMeasurements: 0,
        traceExportFailures: 0,
        metricExportFailures: 1,
      });

      const delivered = extractRecoveryMetrics(collector.requests).filter((r) => r.status === 200);
      expect(delivered.length).toBeGreaterThanOrEqual(1);
      const latestPoint = delivered.at(-1)!.metric.histogram!.dataPoints[0]!;
      expect(Number(latestPoint.count)).toBe(2);
      expect(latestPoint.sum).toBe(5);
      expect(latestPoint.explicitBounds).toEqual([0, 1, 2, 5, 10, 25, 50, 100, 250, 1000]);
      expect(latestPoint.bucketCounts.map(Number)).toEqual([0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0]);

      expectFixedDimensionsAndNoRepoData(collector.requests, [
        CANARY_INSTALLATION.tenantId,
        CANARY_INSTALLATION.installationId,
        CANARY_REPO,
        'a'.repeat(40),
        'b'.repeat(40),
        'c'.repeat(40),
        'd'.repeat(40),
        'e'.repeat(40),
        'f'.repeat(40),
      ]);
    } finally {
      await telemetry.shutdown();
      await collector.close();
    }
  });

  it('omits incomplete inventory from histogram samples and breaks consecutive alerts', async () => {
    const collector = await startLoopbackCollector(200);
    const telemetry = await startWorkerRuntimeTelemetry({
      CTR_OBSERVABILITY_MODE: 'local_reference',
      CTR_OBSERVABILITY_COLLECTOR_URL: collector.url,
    });
    try {
      const scenarios: { heads: SweepHead[]; failAfterHeads?: boolean }[] = [
        { heads: [makeHead(10, 'a'), makeHead(11, 'b')] },
        { heads: [makeHead(12, 'c')], failAfterHeads: true },
        { heads: [makeHead(13, 'd'), makeHead(14, 'e'), makeHead(15, 'f')] },
      ];
      let scenarioIndex = 0;
      const sweep = createOpenPrSweep({
        async *installations() {
          yield CANARY_INSTALLATION;
        },
        async *openHeads() {
          const scenario = scenarios[scenarioIndex]!;
          for (const head of scenario.heads) {
            yield head;
          }
          if (scenario.failAfterHeads) {
            throw new Error('inventory interrupted');
          }
        },
        async enqueue() {
          return 'admitted';
        },
      });
      const alerts: number[] = [];
      const report = createSweepReporter(telemetry.measurements, (event) => {
        alerts.push(event.missedPullRequests);
      });

      const first = await sweep.run();
      expect(first).toEqual({ admitted: 2, reused: 0, failed: 0 });
      await report(first);

      scenarioIndex = 1;
      const interrupted = await sweep.run();
      expect(interrupted).toEqual({ admitted: 1, reused: 0, failed: 1 });
      await report(interrupted);

      scenarioIndex = 2;
      const third = await sweep.run();
      expect(third).toEqual({ admitted: 3, reused: 0, failed: 0 });
      await report(third);

      expect(alerts).toEqual([]);
      expect(await telemetry.flush()).toBe(true);
      expect(telemetry.health()).toEqual({
        invalidMeasurements: 0,
        traceExportFailures: 0,
        metricExportFailures: 0,
      });

      const delivered = extractRecoveryMetrics(collector.requests).filter((r) => r.status === 200);
      expect(delivered.length).toBeGreaterThanOrEqual(1);
      const latestPoint = delivered.at(-1)!.metric.histogram!.dataPoints[0]!;
      expect(Number(latestPoint.count)).toBe(2);
      expect(latestPoint.sum).toBe(5);
      expect(latestPoint.explicitBounds).toEqual([0, 1, 2, 5, 10, 25, 50, 100, 250, 1000]);
      expect(latestPoint.bucketCounts.map(Number)).toEqual([0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0]);

      expectFixedDimensionsAndNoRepoData(collector.requests, [
        CANARY_INSTALLATION.tenantId,
        CANARY_INSTALLATION.installationId,
        CANARY_REPO,
        'a'.repeat(40),
        'b'.repeat(40),
        'c'.repeat(40),
        'd'.repeat(40),
        'e'.repeat(40),
        'f'.repeat(40),
      ]);
    } finally {
      await telemetry.shutdown();
      await collector.close();
    }
  });
});
