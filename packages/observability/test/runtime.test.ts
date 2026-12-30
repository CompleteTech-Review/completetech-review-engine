import { createServer } from 'node:http';
import { once } from 'node:events';
import { metrics, trace } from '@opentelemetry/api';
import { describe, expect, it } from 'vitest';
import { startRuntimeTelemetry } from '../src/runtime.js';
import {
  createDeliveryMetrics,
  DELIVERY_APPS,
  DELIVERY_OUTCOMES,
} from '../src/delivery-metrics.js';
import { createSweepReporter } from '../src/sweep-reporter.js';

async function collector(
  status = 200,
  hang = false,
  traceResponse?: { status: number; delayMs: number },
) {
  const requests: { path: string; headers: Record<string, unknown>; body: string }[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      requests.push({
        path: request.url!,
        headers: request.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      if (hang) return;
      const respond = () => {
        response.writeHead(
          request.url === '/v1/traces' && traceResponse ? traceResponse.status : status,
          { 'content-type': 'application/json' },
        );
        response.end('{}');
      };
      if (request.url === '/v1/traces' && traceResponse) setTimeout(respond, traceResponse.delayMs);
      else respond();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('collector did not bind');
  return {
    requests,
    url: `http://127.0.0.1:${address.port}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}

describe('actual runtime SDK', () => {
  it('accepts runtime measurements in the sweep reporter in disabled mode without exporting', async () => {
    const runtime = await startRuntimeTelemetry({ mode: 'disabled', service: 'api' });
    try {
      const alerts: number[] = [];
      const report = createSweepReporter(runtime.measurements, (event) => {
        alerts.push(event.missedPullRequests);
      });
      await report({ admitted: 2, reused: 0, failed: 0 });
      await report({ admitted: 1, reused: 0, failed: 0 });
      expect(alerts).toEqual([1]);
      expect(await runtime.flush()).toBe(true);
      expect(runtime.health()).toEqual({
        invalidMeasurements: 0,
        traceExportFailures: 0,
        metricExportFailures: 0,
      });
    } finally {
      await runtime.shutdown();
    }
  });

  it('exports complete recovery sweep counts through the runtime collector and omits incomplete sweeps', async () => {
    const local = await collector();
    const runtime = await startRuntimeTelemetry({
      mode: 'local_reference',
      service: 'worker',
      collectorUrl: local.url,
    });
    const collectRecoveryMetrics = () =>
      local.requests
        .filter((request) => request.path === '/v1/metrics')
        .flatMap((request) =>
          (
            JSON.parse(request.body) as {
              resourceMetrics: {
                scopeMetrics: {
                  scope: { name: string };
                  metrics: {
                    name: string;
                    unit?: string;
                    description?: string;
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
          ).resourceMetrics.flatMap((resource) =>
            resource.scopeMetrics.flatMap((scope) =>
              scope.metrics
                .filter((metric) => metric.name === 'ctr.recovery.sweep.missed_pull_requests')
                .map((metric) => ({ scope: scope.scope.name, metric })),
            ),
          ),
        );
    try {
      const alerts: number[] = [];
      const report = createSweepReporter(runtime.measurements, (event) => {
        alerts.push(event.missedPullRequests);
      });

      // Incomplete sweeps must not export a count.
      await report({ admitted: 4, reused: 1, failed: 1 });
      expect(await runtime.flush()).toBe(true);
      expect(collectRecoveryMetrics()).toEqual([]);
      expect(alerts).toEqual([]);

      // Complete sweeps export counts (including zero); incomplete sweeps are omitted and break continuity.
      await report({ admitted: 0, reused: 2, failed: 0 });
      await report({ admitted: 2, reused: 1, failed: 0 });
      await report({ admitted: 1, reused: 0, failed: 0 });
      await report({ admitted: 7, reused: 0, failed: 1 });
      await report({ admitted: 2, reused: 0, failed: 0 });
      expect(alerts).toEqual([1]);
      expect(await runtime.flush()).toBe(true);
      expect(runtime.health()).toEqual({
        invalidMeasurements: 0,
        traceExportFailures: 0,
        metricExportFailures: 0,
      });

      const exported = collectRecoveryMetrics();
      expect(exported.length).toBeGreaterThanOrEqual(1);
      const latest = exported.at(-1)!;
      expect(latest.scope).toBe('ctr-runtime');
      expect(latest.metric.unit).toBe('{pull_request}');
      expect(latest.metric.histogram?.dataPoints).toHaveLength(1);
      const point = latest.metric.histogram!.dataPoints[0]!;
      expect(point.attributes ?? []).toEqual([]);
      expect(Number(point.count)).toBe(4);
      expect(point.sum).toBe(5);
      expect(point.explicitBounds).toEqual([0, 1, 2, 5, 10, 25, 50, 100, 250, 1000]);
      expect(point.bucketCounts.map(Number)).toEqual([1, 1, 2, 0, 0, 0, 0, 0, 0, 0, 0]);
    } finally {
      await runtime.shutdown();
      await local.close();
    }
  });

  it('exports per-app delivery sweep histograms through the real sink and runtime scope', async () => {
    const local = await collector();
    const runtime = await startRuntimeTelemetry({
      mode: 'local_reference',
      service: 'worker',
      collectorUrl: local.url,
    });
    try {
      const sink = createDeliveryMetrics(metrics.getMeter('ctr-runtime'));
      for (const app of DELIVERY_APPS)
        for (const [index, outcome] of DELIVERY_OUTCOMES.entries())
          await sink.record(app, outcome, index);

      const totals = metrics.getMeter('ctr-runtime').createHistogram('ctr.delivery.sweep.total');
      totals.record(99, { app: 'private_canary', outcome: 'observed_failures' });
      totals.record(99, { app: 'review', outcome: 'private_canary' });
      totals.record(99, { app: 'planner', outcome: 'accepted_requests', tenant: 'private_canary' });

      expect(await runtime.flush()).toBe(true);
      const payloads = local.requests
        .filter((request) => request.path === '/v1/metrics')
        .map(
          (request) =>
            JSON.parse(request.body) as {
              resourceMetrics: {
                scopeMetrics: {
                  scope: { name: string };
                  metrics: {
                    name: string;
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
            },
        );
      const streams = payloads.flatMap((payload) =>
        payload.resourceMetrics.flatMap((resource) =>
          resource.scopeMetrics.flatMap((scope) =>
            scope.metrics
              .filter((metric) => metric.name === 'ctr.delivery.sweep.total')
              .map((metric) => ({ scope: scope.scope.name, metric })),
          ),
        ),
      );
      expect(streams.length).toBeGreaterThanOrEqual(1);
      expect(streams.every((stream) => stream.scope === 'ctr-runtime')).toBe(true);
      const points = streams.flatMap((stream) => stream.metric.histogram!.dataPoints);
      const labels = (attributes: { key: string; value: { stringValue?: string } }[] = []) =>
        Object.fromEntries(attributes.map(({ key, value }) => [key, value.stringValue]));
      const rows = points.map((point) => [
        labels(point.attributes),
        Number(point.count),
        point.sum,
      ]);
      expect(rows).toEqual(
        expect.arrayContaining(
          DELIVERY_APPS.flatMap((app) =>
            DELIVERY_OUTCOMES.map((outcome, index) => [{ app, outcome }, 1, index]),
          ),
        ),
      );
      expect(
        rows.every(([attributes]) => {
          const labels = attributes as Record<string, string>;
          return (
            Object.keys(labels).every((key) => key === 'app' || key === 'outcome') &&
            (labels.app === undefined ||
              DELIVERY_APPS.includes(labels.app as (typeof DELIVERY_APPS)[number])) &&
            (labels.outcome === undefined ||
              DELIVERY_OUTCOMES.includes(labels.outcome as (typeof DELIVERY_OUTCOMES)[number]))
          );
        }),
      ).toBe(true);
      expect(JSON.stringify(local.requests)).not.toContain('private_canary');
      expect(await runtime.shutdown()).toBe(true);
      expect(await runtime.shutdown()).toBe(true);
      expect(await runtime.flush()).toBe(false);
    } finally {
      await runtime.shutdown();
      await local.close();
    }
  });

  it('does not register global providers in disabled mode', async () => {
    const tracer = trace.getTracerProvider(),
      meter = metrics.getMeterProvider();
    const runtime = await startRuntimeTelemetry({ mode: 'disabled', service: 'api' });
    await createDeliveryMetrics(metrics.getMeter('ctr-runtime')).record(
      'review',
      'observed_failures',
      0,
    );
    runtime.measurements.beginHttp('health', 'GET').finish(200);
    expect(runtime.enabled).toBe(false);
    expect(await runtime.flush()).toBe(true);
    expect(await runtime.shutdown()).toBe(true);
    expect(trace.getTracerProvider()).toBe(tracer);
    expect(metrics.getMeterProvider()).toBe(meter);
  });

  it('exports webhook counts and the inclusive eight-second histogram bucket', async () => {
    const local = await collector();
    const runtime = await startRuntimeTelemetry({
      mode: 'local_reference',
      service: 'api',
      collectorUrl: local.url,
    });
    try {
      runtime.measurements.beginHttp('webhook_review', 'POST').finish(202);
      runtime.measurements.beginHttp('webhook_review', 'POST').finish(500);
      runtime.measurements.beginHttp('webhook_review', 'POST').finish(undefined, 'aborted');
      expect(await runtime.flush()).toBe(true);
      const payload = JSON.parse(
        local.requests.find((request) => request.path === '/v1/metrics')!.body,
      ) as {
        resourceMetrics: {
          scopeMetrics: {
            metrics: {
              name: string;
              sum?: {
                dataPoints: {
                  attributes: { key: string; value: { stringValue: string } }[];
                  asInt?: string;
                  asDouble?: number;
                }[];
              };
              histogram?: {
                dataPoints: {
                  attributes: { key: string; value: { stringValue: string } }[];
                  count: string;
                  explicitBounds: number[];
                  bucketCounts: string[];
                }[];
              };
            }[];
          }[];
        }[];
      };
      const exported = payload.resourceMetrics.flatMap((resource) =>
        resource.scopeMetrics.flatMap((scope) => scope.metrics),
      );
      const requests = exported.find((metric) => metric.name === 'ctr.runtime.http.requests')!;
      const durations = exported.find((metric) => metric.name === 'ctr.runtime.http.duration')!;
      const labels = (attributes: { key: string; value: { stringValue: string } }[]) =>
        Object.fromEntries(attributes.map(({ key, value }) => [key, value.stringValue]));
      const counts = requests.sum!.dataPoints.map((point) => [
        labels(point.attributes),
        Number(point.asInt ?? point.asDouble),
      ]);
      expect(counts).toHaveLength(3);
      expect(counts).toEqual(
        expect.arrayContaining([
          [{ route: 'webhook_review', method: 'POST', status_class: '2xx', outcome: 'ok' }, 1],
          [{ route: 'webhook_review', method: 'POST', status_class: '5xx', outcome: 'error' }, 1],
          [
            { route: 'webhook_review', method: 'POST', status_class: 'none', outcome: 'aborted' },
            1,
          ],
        ]),
      );
      const accepted = durations.histogram!.dataPoints.find(
        (point) => labels(point.attributes).status_class === '2xx',
      )!;
      expect(labels(accepted.attributes)).toEqual({
        route: 'webhook_review',
        method: 'POST',
        status_class: '2xx',
        outcome: 'ok',
      });
      const boundary = accepted.explicitBounds.indexOf(8);
      expect(boundary).toBeGreaterThanOrEqual(0);
      expect(Number(accepted.count)).toBe(1);
      expect(
        accepted.bucketCounts.slice(0, boundary + 1).reduce((sum, count) => sum + Number(count), 0),
      ).toBe(1);
    } finally {
      await runtime.shutdown();
      await local.close();
    }
  });

  it('exports real OTLP with fixed metadata and removes private bytes', async () => {
    const local = await collector();
    const runtime = await startRuntimeTelemetry({
      mode: 'local_reference',
      service: 'api',
      collectorUrl: local.url,
    });
    try {
      runtime.measurements.beginHttp('webhook_review', 'POST').finish(202);
      const tracer = trace.getTracer('ctr-review', 'private_canary');
      const span = tracer.startSpan('review.run', {
        attributes: {
          'ctr.tenant_id': 'private_canary',
          'ctr.review.outcome': 'non_blocking',
          body: 'private_canary',
        },
      });
      span.addEvent('private_canary');
      span.recordException(new Error('private_canary'));
      span.end();
      const meter = metrics.getMeter('ctr-review', 'private_canary');
      const counter = meter.createCounter('ctr.review.runs');
      for (let i = 0; i < 200; i++)
        counter.add(1, {
          'ctr.tenant_id': `private_canary_${i}`,
          'ctr.review.outcome': 'non_blocking',
        });
      meter.createCounter('private_canary').add(1, { body: 'private_canary' });
      expect(await runtime.flush()).toBe(true);
      expect(local.requests.some((request) => request.path === '/v1/traces')).toBe(true);
      expect(local.requests.some((request) => request.path === '/v1/metrics')).toBe(true);
      const exported = JSON.stringify(local.requests);
      expect(exported).not.toContain('private_canary');
      expect(exported).toContain('ctr-api');
      expect(exported).toContain('ctr.runtime.http.requests');
      const metricPayloads = local.requests
        .filter((request) => request.path === '/v1/metrics')
        .map(
          (request) =>
            JSON.parse(request.body) as {
              resourceMetrics: {
                scopeMetrics: {
                  metrics: {
                    name: string;
                    sum?: { dataPoints: { asDouble?: number; asInt?: string }[] };
                  }[];
                }[];
              }[];
            },
        );
      const reviewMetrics = metricPayloads
        .flatMap((payload) =>
          payload.resourceMetrics.flatMap((resource) =>
            resource.scopeMetrics.flatMap((scope) => scope.metrics),
          ),
        )
        .filter((metric) => metric.name === 'ctr.review.runs');
      expect(reviewMetrics).toHaveLength(1);
      expect(reviewMetrics[0]?.sum?.dataPoints).toHaveLength(1);
      const value = reviewMetrics[0]?.sum?.dataPoints[0];
      expect(Number(value?.asDouble ?? value?.asInt)).toBe(200);
      expect(await runtime.shutdown()).toBe(true);
      expect(await runtime.shutdown()).toBe(true);
      expect(await runtime.flush()).toBe(false);
    } finally {
      await runtime.shutdown();
      await local.close();
    }
  });

  it.each(
    [16, 31, 64, 80].flatMap((count) =>
      (['flush', 'shutdown'] as const).map((action) => ({ count, action })),
    ),
  )('drains $count spans to a healthy collector during $action', async ({ count, action }) => {
    const local = await collector();
    const runtime = await startRuntimeTelemetry({
      mode: 'local_reference',
      service: 'api',
      collectorUrl: local.url,
    });
    try {
      for (let i = 0; i < count; i++) runtime.measurements.beginHttp('health', 'GET').finish(200);
      expect(await runtime[action]()).toBe(true);
      const spans = local.requests
        .filter((request) => request.path === '/v1/traces')
        .flatMap((request) =>
          (
            JSON.parse(request.body) as {
              resourceSpans: { scopeSpans: { spans: unknown[] }[] }[];
            }
          ).resourceSpans.flatMap((resource) =>
            resource.scopeSpans.flatMap((scope) => scope.spans),
          ),
        );
      expect(spans).toHaveLength(count);
      expect(runtime.health().traceExportFailures).toBe(0);
    } finally {
      await runtime.shutdown();
      await local.close();
    }
  });

  it('waits for an active automatic trace export before reporting flush success', async () => {
    const local = await collector(200, false, { status: 400, delayMs: 150 });
    const runtime = await startRuntimeTelemetry({
      mode: 'local_reference',
      service: 'api',
      collectorUrl: local.url,
    });
    try {
      for (let i = 0; i < 16; i++) runtime.measurements.beginHttp('health', 'GET').finish(200);
      expect(await runtime.flush()).toBe(false);
      expect(runtime.health().traceExportFailures).toBe(1);
    } finally {
      await runtime.shutdown();
      await local.close();
    }
  });

  it('keeps exporter refusal out of business operations and permits startup after shutdown', async () => {
    const local = await collector(400);
    const runtime = await startRuntimeTelemetry({
      mode: 'local_reference',
      service: 'worker',
      collectorUrl: local.url,
    });
    try {
      expect(() => runtime.measurements.beginHttp('other', 'GET').finish(500)).not.toThrow();
      expect(await runtime.flush()).toBe(false);
      expect(
        runtime.health().traceExportFailures + runtime.health().metricExportFailures,
      ).toBeGreaterThan(0);
      expect(await runtime.shutdown()).toBe(false);
      const replacement = await startRuntimeTelemetry({
        mode: 'local_reference',
        service: 'worker',
        collectorUrl: local.url,
      });
      await replacement.shutdown();
    } finally {
      await runtime.shutdown();
      await local.close();
    }
  });

  it('bounds an unresponsive collector and repeated shutdown', async () => {
    const local = await collector(200, true);
    const runtime = await startRuntimeTelemetry({
      mode: 'local_reference',
      service: 'api',
      collectorUrl: local.url,
    });
    try {
      runtime.measurements.beginHttp('health', 'GET').finish(200);
      const started = performance.now();
      const [first, second] = await Promise.all([runtime.shutdown(), runtime.shutdown()]);
      expect(first).toBe(false);
      expect(second).toBe(false);
      expect(performance.now() - started).toBeLessThan(5000);
    } finally {
      await runtime.shutdown();
      await local.close();
    }
  }, 7000);

  it('cleans partial registration while preserving a conflicting meter provider', async () => {
    const noop = metrics.getMeter('noop');
    const existing = { getMeter: () => noop };
    expect(metrics.setGlobalMeterProvider(existing)).toBe(true);
    const registered = metrics.getMeterProvider();
    try {
      await expect(
        startRuntimeTelemetry({
          mode: 'local_reference',
          service: 'api',
          collectorUrl: 'http://127.0.0.1:1',
        }),
      ).rejects.toThrow('Observability SDK registration failed');
      expect(metrics.getMeterProvider()).toBe(registered);
    } finally {
      metrics.disable();
    }
    const runtime = await startRuntimeTelemetry({
      mode: 'local_reference',
      service: 'api',
      collectorUrl: 'http://127.0.0.1:1',
    });
    expect(await runtime.shutdown()).toBe(true);
  });

  it('fails with fixed diagnostics without disabling another host global provider', async () => {
    const noop = trace.getTracer('noop');
    const existing = { getTracer: () => noop };
    expect(trace.setGlobalTracerProvider(existing)).toBe(true);
    const registered = trace.getTracerProvider();
    try {
      await expect(
        startRuntimeTelemetry({
          mode: 'local_reference',
          service: 'api',
          collectorUrl: 'http://127.0.0.1:1',
        }),
      ).rejects.toThrow('Observability SDK registration failed');
      expect(trace.getTracerProvider()).toBe(registered);
    } finally {
      trace.disable();
    }
  });
});
