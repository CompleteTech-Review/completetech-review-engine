import { createServer } from 'node:http';
import { once } from 'node:events';
import { metrics, trace } from '@opentelemetry/api';
import { describe, expect, it } from 'vitest';
import { startRuntimeTelemetry } from '../src/runtime.js';

async function collector(status = 200, hang = false) {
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
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}

describe('actual runtime SDK', () => {
  it('does not register global providers in disabled mode', async () => {
    const tracer = trace.getTracerProvider(),
      meter = metrics.getMeterProvider();
    const runtime = await startRuntimeTelemetry({ mode: 'disabled', service: 'api' });
    runtime.measurements.beginHttp('health', 'GET').finish(200);
    expect(runtime.enabled).toBe(false);
    expect(await runtime.flush()).toBe(true);
    expect(await runtime.shutdown()).toBe(true);
    expect(trace.getTracerProvider()).toBe(tracer);
    expect(metrics.getMeterProvider()).toBe(meter);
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
