import { once } from 'node:events';
import { createServer } from 'node:http';
import { createSweepReporter } from '@ctr/observability';
import { startRuntimeTelemetry, type RuntimeTelemetry } from '@ctr/observability';
import { describe, expect, it, vi } from 'vitest';
import {
  createOpenPrSweep,
  type OpenHeadPage,
  type SweepHead,
  type SweepInstallation,
  type SweepResult,
} from '../src/open-pr-sweep.js';

interface RecordedRequest {
  readonly path: string;
  readonly body: string;
}

interface LoopbackListener {
  readonly requests: RecordedRequest[];
  readonly url: string;
  readonly closed: () => boolean;
  close(): Promise<void>;
}

interface RecoveryMetricPoint {
  readonly attributes?: readonly { key: string; value: { stringValue?: string } }[];
  readonly count: string;
  readonly sum?: number;
  readonly explicitBounds: readonly number[];
  readonly bucketCounts: readonly string[];
}

interface RecoveryMetricObservation {
  readonly scope: string;
  readonly unit: string | undefined;
  readonly dataPoints: readonly RecoveryMetricPoint[];
}

const TENANT_CANARY = 'tenant-canary-9f3a';
const INSTALLATION_CANARY = 'installation-canary-4b2c';
const REPOSITORY_CANARY = 'repo-canary-7d1e';
const HEAD_CANARY_1 = 'ca0a000000000000000000000000000000000001';
const HEAD_CANARY_2 = 'ca0a000000000000000000000000000000000002';
const HEAD_CANARY_3 = 'ca0a000000000000000000000000000000000003';
const HEAD_CANARY_4 = 'ca0a000000000000000000000000000000000004';
const EXPECTED_BOUNDS = [0, 1, 2, 5, 10, 25, 50, 100, 250, 1000];

const INSTALLATION: SweepInstallation = {
  tenantId: TENANT_CANARY,
  installationId: INSTALLATION_CANARY,
};

async function startLoopbackListener(status = 200): Promise<LoopbackListener> {
  const requests: RecordedRequest[] = [];
  let isClosed = false;
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      requests.push({
        path: request.url ?? '/',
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
    throw new Error('Loopback listener did not bind');
  }
  return {
    requests,
    url: `http://127.0.0.1:${address.port}`,
    closed: () => isClosed,
    async close() {
      if (isClosed) return;
      isClosed = true;
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}

function collectRecoveryMetrics(requests: readonly RecordedRequest[]): RecoveryMetricObservation[] {
  return requests
    .filter((request) => request.path === '/v1/metrics')
    .flatMap((request) => {
      const payload = JSON.parse(request.body) as {
        resourceMetrics?: readonly {
          scopeMetrics?: readonly {
            scope: { name: string };
            metrics: readonly {
              name: string;
              unit?: string;
              histogram?: {
                dataPoints: readonly RecoveryMetricPoint[];
              };
            }[];
          }[];
        }[];
      };
      return (payload.resourceMetrics ?? []).flatMap((resource) =>
        (resource.scopeMetrics ?? []).flatMap((scope) =>
          scope.metrics
            .filter((metric) => metric.name === 'ctr.recovery.sweep.missed_pull_requests')
            .map((metric) => ({
              scope: scope.scope.name,
              unit: metric.unit,
              dataPoints: metric.histogram?.dataPoints ?? [],
            })),
        ),
      );
    });
}

function assertNoCanaries(requests: readonly RecordedRequest[]): void {
  const serialized = JSON.stringify(requests);
  for (const canary of [
    TENANT_CANARY,
    INSTALLATION_CANARY,
    REPOSITORY_CANARY,
    HEAD_CANARY_1,
    HEAD_CANARY_2,
    HEAD_CANARY_3,
    HEAD_CANARY_4,
  ]) {
    expect(serialized).not.toContain(canary);
  }
}

interface SweepScenario {
  readonly pages: readonly [OpenHeadPage, OpenHeadPage];
  readonly failSecondPage?: boolean;
  readonly outcomes: Readonly<Record<string, 'admitted' | 'reused'>>;
  readonly expectedResult: SweepResult;
  readonly expectedCount: number;
  readonly expectedSum: number;
  readonly expectedBuckets: readonly number[];
  readonly expectedAlerts: readonly { missedPullRequests: number }[];
}

function makeHead(pullNumber: number, headSha: string): Omit<SweepHead, 'repositoryId'> {
  return { pullNumber, headSha };
}

function createTickGate() {
  let resolveNext: (() => void) | undefined;
  return {
    arm() {
      return new Promise<void>((resolve) => {
        resolveNext = resolve;
      });
    },
    release() {
      const resolve = resolveNext;
      resolveNext = undefined;
      resolve?.();
    },
  };
}

describe('scheduled open PR sweep telemetry export', () => {
  it('exports paged sweep observations via local_reference OTLP and acknowledges consecutive-positive alerts', async () => {
    const otlp = await startLoopbackListener(200);
    const alertReceiver = await startLoopbackListener(200);
    let runtime: RuntimeTelemetry | undefined;
    let stop: (() => void) | undefined;

    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      runtime = await startRuntimeTelemetry({
        mode: 'local_reference',
        service: 'worker',
        collectorUrl: otlp.url,
      });

      const scenarios: readonly SweepScenario[] = [
        // 1. Mixed reused and admitted heads across two pages.
        {
          pages: [
            {
              repositoryId: REPOSITORY_CANARY,
              heads: [makeHead(1, HEAD_CANARY_1), makeHead(2, HEAD_CANARY_2)],
              next: 'cursor-page-2',
            },
            {
              repositoryId: REPOSITORY_CANARY,
              heads: [makeHead(3, HEAD_CANARY_3), makeHead(4, HEAD_CANARY_4)],
              next: null,
            },
          ],
          outcomes: {
            [HEAD_CANARY_1]: 'reused',
            [HEAD_CANARY_2]: 'admitted',
            [HEAD_CANARY_3]: 'reused',
            [HEAD_CANARY_4]: 'admitted',
          },
          expectedResult: { admitted: 2, reused: 2, failed: 0 },
          expectedCount: 1,
          expectedSum: 2,
          expectedBuckets: [0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0],
          expectedAlerts: [],
        },
        // 2. Failed later page: incomplete sweep omitted from histogram and resets streak.
        {
          pages: [
            {
              repositoryId: REPOSITORY_CANARY,
              heads: [makeHead(1, HEAD_CANARY_1)],
              next: 'cursor-page-2',
            },
            {
              repositoryId: REPOSITORY_CANARY,
              heads: [],
              next: null,
            },
          ],
          failSecondPage: true,
          outcomes: {
            [HEAD_CANARY_1]: 'admitted',
          },
          expectedResult: { admitted: 1, reused: 0, failed: 1 },
          expectedCount: 1,
          expectedSum: 2,
          expectedBuckets: [0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0],
          expectedAlerts: [],
        },
        // 3. Complete positive after failure: must not alert because streak was reset.
        {
          pages: [
            {
              repositoryId: REPOSITORY_CANARY,
              heads: [makeHead(1, HEAD_CANARY_1)],
              next: 'cursor-page-2',
            },
            {
              repositoryId: REPOSITORY_CANARY,
              heads: [],
              next: null,
            },
          ],
          outcomes: {
            [HEAD_CANARY_1]: 'admitted',
          },
          expectedResult: { admitted: 1, reused: 0, failed: 0 },
          expectedCount: 2,
          expectedSum: 3,
          expectedBuckets: [0, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0],
          expectedAlerts: [],
        },
        // 4. Complete zero: records a zero observation and resets streak.
        {
          pages: [
            {
              repositoryId: REPOSITORY_CANARY,
              heads: [makeHead(1, HEAD_CANARY_1), makeHead(2, HEAD_CANARY_2)],
              next: 'cursor-page-2',
            },
            {
              repositoryId: REPOSITORY_CANARY,
              heads: [],
              next: null,
            },
          ],
          outcomes: {
            [HEAD_CANARY_1]: 'reused',
            [HEAD_CANARY_2]: 'reused',
          },
          expectedResult: { admitted: 0, reused: 2, failed: 0 },
          expectedCount: 3,
          expectedSum: 3,
          expectedBuckets: [1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0],
          expectedAlerts: [],
        },
        // 5. First positive sweep after zero: must not alert yet.
        {
          pages: [
            {
              repositoryId: REPOSITORY_CANARY,
              heads: [makeHead(1, HEAD_CANARY_1)],
              next: 'cursor-page-2',
            },
            {
              repositoryId: REPOSITORY_CANARY,
              heads: [makeHead(2, HEAD_CANARY_2)],
              next: null,
            },
          ],
          outcomes: {
            [HEAD_CANARY_1]: 'admitted',
            [HEAD_CANARY_2]: 'reused',
          },
          expectedResult: { admitted: 1, reused: 1, failed: 0 },
          expectedCount: 4,
          expectedSum: 4,
          expectedBuckets: [1, 2, 1, 0, 0, 0, 0, 0, 0, 0, 0],
          expectedAlerts: [],
        },
        // 6. Second consecutive positive sweep: alert fires and is acknowledged on loopback.
        {
          pages: [
            {
              repositoryId: REPOSITORY_CANARY,
              heads: [makeHead(1, HEAD_CANARY_1), makeHead(2, HEAD_CANARY_2)],
              next: 'cursor-page-2',
            },
            {
              repositoryId: REPOSITORY_CANARY,
              heads: [makeHead(3, HEAD_CANARY_3)],
              next: null,
            },
          ],
          outcomes: {
            [HEAD_CANARY_1]: 'admitted',
            [HEAD_CANARY_2]: 'admitted',
            [HEAD_CANARY_3]: 'admitted',
          },
          expectedResult: { admitted: 3, reused: 0, failed: 0 },
          expectedCount: 5,
          expectedSum: 7,
          expectedBuckets: [1, 2, 1, 1, 0, 0, 0, 0, 0, 0, 0],
          expectedAlerts: [{ missedPullRequests: 3 }],
        },
        // 7. Third consecutive positive sweep: alert fires again with updated count.
        {
          pages: [
            {
              repositoryId: REPOSITORY_CANARY,
              heads: [makeHead(1, HEAD_CANARY_1)],
              next: 'cursor-page-2',
            },
            {
              repositoryId: REPOSITORY_CANARY,
              heads: [makeHead(2, HEAD_CANARY_2)],
              next: null,
            },
          ],
          outcomes: {
            [HEAD_CANARY_1]: 'admitted',
            [HEAD_CANARY_2]: 'reused',
          },
          expectedResult: { admitted: 1, reused: 1, failed: 0 },
          expectedCount: 6,
          expectedSum: 8,
          expectedBuckets: [1, 3, 1, 1, 0, 0, 0, 0, 0, 0, 0],
          expectedAlerts: [{ missedPullRequests: 3 }, { missedPullRequests: 1 }],
        },
      ];

      let activeScenario: SweepScenario | undefined;
      const reportedResults: SweepResult[] = [];
      const gate = createTickGate();

      const report = createSweepReporter(runtime.measurements, async (event) => {
        const response = await fetch(`${alertReceiver.url}/alerts/recovery-sweep`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(event),
        });
        if (!response.ok) {
          throw new Error(`Alert receiver rejected delivery with ${response.status}`);
        }
      });

      const onReportError = vi.fn();

      const sweep = createOpenPrSweep({
        async installationPage(after) {
          expect(after).toBeNull();
          return { installations: [INSTALLATION], next: null };
        },
        async repositoryPage(source, after) {
          expect(source).toEqual(INSTALLATION);
          expect(after).toBeNull();
          return {
            installationId: INSTALLATION_CANARY,
            repositories: [{ repositoryId: REPOSITORY_CANARY }],
            next: null,
          };
        },
        async openHeadPage(source, repositoryId, after) {
          expect(source).toEqual(INSTALLATION);
          expect(repositoryId).toBe(REPOSITORY_CANARY);
          const scenario = activeScenario;
          if (!scenario) throw new Error('No active sweep scenario');
          if (after === null) return scenario.pages[0];
          if (after === 'cursor-page-2') {
            if (scenario.failSecondPage) {
              throw new Error('Synthetic later-page failure');
            }
            return scenario.pages[1];
          }
          throw new Error(`Unexpected cursor: ${after}`);
        },
        async enqueue(source, head) {
          expect(source).toEqual(INSTALLATION);
          expect(head.repositoryId).toBe(REPOSITORY_CANARY);
          const outcome = activeScenario?.outcomes[head.headSha];
          if (!outcome) {
            throw new Error(`Unexpected head SHA: ${head.headSha}`);
          }
          return outcome;
        },
      });

      stop = sweep.schedule(
        100,
        async (result) => {
          reportedResults.push(result);
          await report(result);
          setImmediate(() => gate.release());
        },
        (result, error) => {
          onReportError(result, error);
          setImmediate(() => gate.release());
        },
      );

      for (const scenario of scenarios) {
        activeScenario = scenario;
        const done = gate.arm();
        vi.advanceTimersByTime(100);
        await done;

        expect(reportedResults.at(-1)).toEqual(scenario.expectedResult);
        expect(await runtime.flush()).toBe(true);

        const observations = collectRecoveryMetrics(otlp.requests);
        expect(observations.length).toBeGreaterThanOrEqual(1);
        const latest = observations.at(-1)!;
        expect(latest.scope).toBe('ctr-runtime');
        expect(latest.unit).toBe('{pull_request}');
        expect(latest.dataPoints).toHaveLength(1);
        const point = latest.dataPoints[0]!;
        expect(point.attributes ?? []).toEqual([]);
        expect(Number(point.count)).toBe(scenario.expectedCount);
        expect(point.sum).toBe(scenario.expectedSum);
        expect(point.explicitBounds).toEqual(EXPECTED_BOUNDS);
        expect(point.bucketCounts.map(Number)).toEqual(scenario.expectedBuckets);

        const receivedAlerts = alertReceiver.requests
          .filter((request) => request.path === '/alerts/recovery-sweep')
          .map((request) => JSON.parse(request.body) as { missedPullRequests: number });
        expect(receivedAlerts).toEqual(scenario.expectedAlerts);
      }

      expect(onReportError).not.toHaveBeenCalled();
      expect(runtime.health()).toEqual({
        invalidMeasurements: 0,
        traceExportFailures: 0,
        metricExportFailures: 0,
      });
      assertNoCanaries(otlp.requests);
      assertNoCanaries(alertReceiver.requests);
    } finally {
      stop?.();
      vi.useRealTimers();
      await runtime?.shutdown();
      await otlp.close();
      await alertReceiver.close();
    }

    expect(otlp.closed()).toBe(true);
    expect(alertReceiver.closed()).toBe(true);
  });

  it('stops scheduling and closes loopback listeners when alert delivery fails', async () => {
    const otlp = await startLoopbackListener(200);
    const alertReceiver = await startLoopbackListener(503);
    let runtime: RuntimeTelemetry | undefined;
    let stop: (() => void) | undefined;
    const onReportError = vi.fn();

    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      runtime = await startRuntimeTelemetry({
        mode: 'local_reference',
        service: 'worker',
        collectorUrl: otlp.url,
      });

      const gate = createTickGate();
      const report = createSweepReporter(runtime.measurements, async (event) => {
        const response = await fetch(`${alertReceiver.url}/alerts/recovery-sweep`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(event),
        });
        if (!response.ok) {
          throw new Error(`Alert receiver rejected delivery with ${response.status}`);
        }
      });

      const sweep = createOpenPrSweep({
        async installationPage() {
          return { installations: [INSTALLATION], next: null };
        },
        async repositoryPage() {
          return {
            installationId: INSTALLATION_CANARY,
            repositories: [{ repositoryId: REPOSITORY_CANARY }],
            next: null,
          };
        },
        async openHeadPage() {
          return {
            repositoryId: REPOSITORY_CANARY,
            heads: [makeHead(1, HEAD_CANARY_1)],
            next: null,
          };
        },
        async enqueue() {
          return 'admitted' as const;
        },
      });

      stop = sweep.schedule(
        100,
        async (result) => {
          await report(result);
          setImmediate(() => gate.release());
        },
        (result, error) => {
          onReportError(result, error);
          setImmediate(() => gate.release());
        },
      );

      for (let tick = 0; tick < 2; tick++) {
        const done = gate.arm();
        vi.advanceTimersByTime(100);
        await done;
      }

      expect(await runtime.flush()).toBe(true);
      expect(onReportError).toHaveBeenCalledOnce();
      expect(onReportError.mock.calls[0]?.[0]).toEqual({ admitted: 1, reused: 0, failed: 0 });
      expect(onReportError.mock.calls[0]?.[1]).toBeInstanceOf(Error);

      const latest = collectRecoveryMetrics(otlp.requests).at(-1)!;
      expect(Number(latest.dataPoints[0]!.count)).toBe(2);
      expect(latest.dataPoints[0]!.sum).toBe(2);
      assertNoCanaries(otlp.requests);
      assertNoCanaries(alertReceiver.requests);
    } finally {
      stop?.();
      vi.useRealTimers();
      await runtime?.shutdown();
      await otlp.close();
      await alertReceiver.close();
    }

    expect(otlp.closed()).toBe(true);
    expect(alertReceiver.closed()).toBe(true);
  });
});
