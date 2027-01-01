import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { createDeliveryMetrics } from '../../src/delivery-metrics.js';

export function createDeliveryWindowReader(temporality = AggregationTemporality.CUMULATIVE) {
  const exporter = new InMemoryMetricExporter(temporality);
  const reader = new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 60_000 });
  const provider = new MeterProvider({ readers: [reader] });
  const metrics = createDeliveryMetrics(provider.getMeter('delivery-window-replay'));

  return {
    metrics,
    async collect() {
      await provider.forceFlush();
      const exported =
        exporter
          .getMetrics()
          .at(-1)
          ?.scopeMetrics.flatMap((scope) => scope.metrics) ?? [];
      const histogram = exported.find(
        (metric) => metric.descriptor.name === 'ctr.delivery.sweep.total',
      );
      return {
        temporality: temporality === AggregationTemporality.CUMULATIVE ? 'cumulative' : 'delta',
        points: (histogram?.dataPoints ?? []).map((point) => ({
          attributes: point.attributes,
          count: point.value.count,
          sum: point.value.sum,
        })),
      };
    },
    shutdown: () => provider.shutdown(),
  };
}
