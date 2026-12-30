import { describe, expect, it } from 'vitest';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { createDeliveryMetrics } from '../src/delivery-metrics.js';

describe('delivery sweep metrics', () => {
  it('records every valid per-sweep observation with bounded dimensions', async () => {
    const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    const reader = new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 60000 });
    const provider = new MeterProvider({ readers: [reader] });
    try {
      const metrics = createDeliveryMetrics(provider.getMeter('test'));
      await metrics.record('review', 'observed_failures', 2);
      await metrics.record('review', 'accepted_requests', 0);
      await metrics.record('planner', 'alert_conditions', 1);
      await provider.forceFlush();
      const metric = exporter
        .getMetrics()
        .flatMap((resource) => resource.scopeMetrics.flatMap((scope) => scope.metrics))
        .find((item) => item.descriptor.name === 'ctr.delivery.sweep.total');
      const points = metric?.dataPoints ?? [];
      expect(points).toHaveLength(3);
      const sums = points.map((point) => [
        point.attributes,
        typeof point.value === 'object' && 'sum' in point.value ? point.value.sum : null,
      ]);
      expect(sums).toEqual(
        expect.arrayContaining([
          [{ app: 'review', outcome: 'observed_failures' }, 2],
          [{ app: 'review', outcome: 'accepted_requests' }, 0],
          [{ app: 'planner', outcome: 'alert_conditions' }, 1],
        ]),
      );
    } finally {
      await provider.shutdown();
    }
  });

  it('rejects invalid counts and dimensions before recording', async () => {
    const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    const reader = new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 60000 });
    const provider = new MeterProvider({ readers: [reader] });
    try {
      const metrics = createDeliveryMetrics(provider.getMeter('test'));
      for (const value of [
        -1,
        1.5,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.MAX_SAFE_INTEGER + 1,
      ]) {
        await metrics.record('review', 'observed_failures', value);
      }
      await metrics.record('private-app', 'observed_failures', 1);
      await metrics.record('review', 'private-outcome', 1);
      await provider.forceFlush();
      const metric = exporter
        .getMetrics()
        .flatMap((resource) => resource.scopeMetrics.flatMap((scope) => scope.metrics))
        .find((item) => item.descriptor.name === 'ctr.delivery.sweep.total');
      expect(metric?.dataPoints ?? []).toHaveLength(0);
    } finally {
      await provider.shutdown();
    }
  });
});
