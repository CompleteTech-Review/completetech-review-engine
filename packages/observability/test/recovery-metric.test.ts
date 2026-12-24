import { trace } from '@opentelemetry/api';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { expect, it } from 'vitest';
import { createRuntimeMeasurements } from '../src/measurements.js';

it('records complete sweep counts including zero, but not unavailable evidence', async () => {
  const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const reader = new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 60000 });
  const provider = new MeterProvider({ readers: [reader] });
  const m = createRuntimeMeasurements(provider.getMeter('test'), trace.getTracer('test'), {
    invalidMeasurements: 0,
  });
  m.recordRecoverySweep({
    evidence: 'incomplete',
    missedPullRequests: null,
    twoPositiveEligible: null,
  });
  m.recordRecoverySweep({
    evidence: 'unavailable',
    missedPullRequests: null,
    twoPositiveEligible: null,
  });
  await provider.forceFlush();
  expect(
    exporter
      .getMetrics()
      .flatMap((x) => x.scopeMetrics.flatMap((s) => s.metrics))
      .find((x) => x.descriptor.name === 'ctr.recovery.sweep.missed_pull_requests'),
  ).toBeUndefined();
  m.recordRecoverySweep({
    evidence: 'complete',
    missedPullRequests: 0,
    twoPositiveEligible: false,
  });
  m.recordRecoverySweep({
    evidence: 'complete',
    missedPullRequests: 2,
    twoPositiveEligible: false,
  });
  await provider.forceFlush();
  const metric = exporter
    .getMetrics()
    .flatMap((x) => x.scopeMetrics.flatMap((s) => s.metrics))
    .find((x) => x.descriptor.name === 'ctr.recovery.sweep.missed_pull_requests');
  expect(metric?.dataPoints).toHaveLength(1);
  expect(metric?.dataPoints[0]?.attributes).toEqual({});
  expect(metric?.dataPoints[0]?.value).toMatchObject({ count: 2, sum: 2 });
  await provider.shutdown();
});
