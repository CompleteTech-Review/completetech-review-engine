import { trace } from '@opentelemetry/api';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { describe, expect, it } from 'vitest';
import {
  createRuntimeMeasurements,
  createSweepReporter,
  summarizeRecoverySweep,
  type RecoverySweep,
  type RecoverySweepSummary,
  type SweepReport,
} from '../src/index.js';

interface SyntheticSweep {
  readonly admitted: number;
  readonly reused: number;
  readonly unresolved?: number;
  readonly snapshotMismatch?: number;
  readonly failed?: number;
}

interface StreamScenario {
  readonly name: string;
  readonly sweeps: readonly SyntheticSweep[];
}

function toRecoverySweep(entry: SyntheticSweep): RecoverySweep {
  if ((entry.failed ?? 0) > 0) {
    return { evidence: 'incomplete' };
  }
  const outcomes: Array<'admitted' | 'reused' | 'unresolved' | 'snapshot-mismatch'> = [];
  for (let i = 0; i < entry.admitted; i++) outcomes.push('admitted');
  for (let i = 0; i < entry.reused; i++) outcomes.push('reused');
  for (let i = 0; i < (entry.unresolved ?? 0); i++) outcomes.push('unresolved');
  for (let i = 0; i < (entry.snapshotMismatch ?? 0); i++) outcomes.push('snapshot-mismatch');
  return { evidence: 'complete', outcomes };
}

function toSweepReport(entry: SyntheticSweep): SweepReport {
  const failed = entry.failed ?? 0;
  if (failed > 0) {
    return {
      admitted: entry.admitted,
      reused: entry.reused,
      failed,
    };
  }
  return {
    admitted: entry.admitted,
    reused: entry.reused + (entry.unresolved ?? 0) + (entry.snapshotMismatch ?? 0),
    failed: 0,
  };
}

function computeExpectedFromStream(sweeps: readonly SyntheticSweep[]): {
  readonly summaries: RecoverySweepSummary[];
  readonly alerts: Array<{ readonly missedPullRequests: number }>;
  readonly adjacentPositivePairCount: number;
} {
  const summaries: RecoverySweepSummary[] = [];
  const alerts: Array<{ readonly missedPullRequests: number }> = [];
  let adjacentPositivePairCount = 0;

  for (let i = 0; i < sweeps.length; i++) {
    const current = sweeps[i]!;
    const currentComplete = (current.failed ?? 0) === 0;
    if (!currentComplete) {
      summaries.push({
        evidence: 'incomplete',
        missedPullRequests: null,
        twoPositiveEligible: null,
      });
      continue;
    }
    const previous = i > 0 ? sweeps[i - 1]! : null;
    const previousCompletePositive =
      previous !== null && (previous.failed ?? 0) === 0 && previous.admitted > 0;
    const isPair = previousCompletePositive && current.admitted > 0;
    if (isPair) {
      adjacentPositivePairCount++;
      alerts.push({ missedPullRequests: current.admitted });
    }
    summaries.push({
      evidence: 'complete',
      missedPullRequests: current.admitted,
      twoPositiveEligible: isPair,
    });
  }

  return { summaries, alerts, adjacentPositivePairCount };
}

function reduceStream(sweeps: readonly SyntheticSweep[]): RecoverySweepSummary[] {
  const results: RecoverySweepSummary[] = [];
  let previous: RecoverySweepSummary | null = null;
  for (let i = 0; i < sweeps.length; i++) {
    const summary = summarizeRecoverySweep(previous, toRecoverySweep(sweeps[i]!), i > 0);
    results.push(summary);
    previous = summary;
  }
  return results;
}

const STREAM_SCENARIOS: readonly StreamScenario[] = [
  {
    name: 'single zero-work sweep',
    sweeps: [{ admitted: 0, reused: 2 }],
  },
  {
    name: 'single positive sweep',
    sweeps: [{ admitted: 2, reused: 1 }],
  },
  {
    name: 'single failed inventory',
    sweeps: [{ admitted: 3, reused: 1, failed: 1 }],
  },
  {
    name: 'zero work only with reused, unresolved and snapshot mismatches',
    sweeps: [
      { admitted: 0, reused: 0 },
      { admitted: 0, reused: 2, unresolved: 1 },
      { admitted: 0, reused: 1, snapshotMismatch: 2 },
    ],
  },
  {
    name: 'mixed admissions and reused heads in a single positive pair',
    sweeps: [
      { admitted: 2, reused: 3, unresolved: 1 },
      { admitted: 1, reused: 0, snapshotMismatch: 1 },
    ],
  },
  {
    name: 'long positive streak with overlapping pairs',
    sweeps: [
      { admitted: 1, reused: 2 },
      { admitted: 2, reused: 1 },
      { admitted: 1, reused: 0 },
      { admitted: 3, reused: 4, unresolved: 1 },
      { admitted: 2, reused: 1, snapshotMismatch: 1 },
    ],
  },
  {
    name: 'interruption before a positive streak',
    sweeps: [
      { admitted: 1, reused: 0, failed: 1 },
      { admitted: 2, reused: 1 },
      { admitted: 3, reused: 0 },
    ],
  },
  {
    name: 'interruption after a positive sample',
    sweeps: [
      { admitted: 2, reused: 1 },
      { admitted: 4, reused: 2, failed: 2 },
      { admitted: 1, reused: 0 },
    ],
  },
  {
    name: 'interruption on both sides of a positive sample',
    sweeps: [
      { admitted: 1, reused: 1, failed: 1 },
      { admitted: 2, reused: 1 },
      { admitted: 2, reused: 1, failed: 1 },
      { admitted: 3, reused: 2 },
    ],
  },
  {
    name: 'zero-work sweep between positive samples',
    sweeps: [
      { admitted: 2, reused: 1 },
      { admitted: 0, reused: 3, unresolved: 1, snapshotMismatch: 1 },
      { admitted: 1, reused: 2 },
    ],
  },
  {
    name: 'multiple streaks separated by zero work and failed inventories',
    sweeps: [
      { admitted: 0, reused: 1 },
      { admitted: 1, reused: 2 },
      { admitted: 2, reused: 0 },
      { admitted: 3, reused: 1 },
      { admitted: 0, reused: 2 },
      { admitted: 4, reused: 0 },
      { admitted: 1, reused: 1, failed: 1 },
      { admitted: 2, reused: 0 },
      { admitted: 1, reused: 3, unresolved: 1 },
      { admitted: 0, reused: 0 },
    ],
  },
];

describe('sweep summary stream parity', () => {
  it.each(STREAM_SCENARIOS)(
    'agrees between reducer, reporter and independent pair count: $name',
    async ({ sweeps }) => {
      const expected = computeExpectedFromStream(sweeps);
      const reduced = reduceStream(sweeps);

      const capturedMeasurements: RecoverySweepSummary[] = [];
      const capturedAlerts: Array<{ readonly missedPullRequests: number }> = [];
      const report = createSweepReporter(
        {
          recordRecoverySweep(summary) {
            capturedMeasurements.push({ ...summary });
          },
        },
        (event) => {
          capturedAlerts.push({ ...event });
        },
      );

      for (const entry of sweeps) {
        await report(toSweepReport(entry));
      }

      expect(reduced).toEqual(expected.summaries);
      expect(capturedMeasurements).toEqual(expected.summaries);
      expect(capturedMeasurements).toEqual(reduced);
      expect(capturedAlerts).toEqual(expected.alerts);
      expect(capturedAlerts).toHaveLength(expected.adjacentPositivePairCount);
    },
  );

  it('keeps two interleaved reporter instances isolated and aligned with their own streams', async () => {
    const streamA: SyntheticSweep[] = [];
    const streamB: SyntheticSweep[] = [];

    const measurementsA: RecoverySweepSummary[] = [];
    const measurementsB: RecoverySweepSummary[] = [];
    const alertsA: Array<{ readonly missedPullRequests: number }> = [];
    const alertsB: Array<{ readonly missedPullRequests: number }> = [];

    const reportA = createSweepReporter(
      { recordRecoverySweep: (summary) => void measurementsA.push({ ...summary }) },
      (event) => void alertsA.push({ ...event }),
    );
    const reportB = createSweepReporter(
      { recordRecoverySweep: (summary) => void measurementsB.push({ ...summary }) },
      (event) => void alertsB.push({ ...event }),
    );

    const schedule: ReadonlyArray<{ readonly stream: 'A' | 'B'; readonly entry: SyntheticSweep }> =
      [
        { stream: 'A', entry: { admitted: 2, reused: 1 } },
        { stream: 'B', entry: { admitted: 1, reused: 0 } },
        { stream: 'A', entry: { admitted: 3, reused: 0, unresolved: 1 } },
        { stream: 'B', entry: { admitted: 2, reused: 1, failed: 1 } },
        { stream: 'A', entry: { admitted: 1, reused: 2 } },
        { stream: 'B', entry: { admitted: 4, reused: 0 } },
        { stream: 'A', entry: { admitted: 0, reused: 3 } },
        { stream: 'B', entry: { admitted: 2, reused: 1, snapshotMismatch: 1 } },
        { stream: 'A', entry: { admitted: 1, reused: 0 } },
        { stream: 'B', entry: { admitted: 1, reused: 1 } },
      ];

    for (const step of schedule) {
      if (step.stream === 'A') {
        streamA.push(step.entry);
        await reportA(toSweepReport(step.entry));
      } else {
        streamB.push(step.entry);
        await reportB(toSweepReport(step.entry));
      }
    }

    const expectedA = computeExpectedFromStream(streamA);
    const expectedB = computeExpectedFromStream(streamB);

    expect(reduceStream(streamA)).toEqual(expectedA.summaries);
    expect(measurementsA).toEqual(expectedA.summaries);
    expect(alertsA).toEqual(expectedA.alerts);
    expect(alertsA).toHaveLength(2);

    expect(reduceStream(streamB)).toEqual(expectedB.summaries);
    expect(measurementsB).toEqual(expectedB.summaries);
    expect(alertsB).toEqual(expectedB.alerts);
    expect(alertsB).toHaveLength(2);
  });

  it('does not assume continuity across a simulated restart', async () => {
    const preRestart: SyntheticSweep = { admitted: 2, reused: 1 };
    const postRestartFirst: SyntheticSweep = { admitted: 3, reused: 0 };
    const postRestartSecond: SyntheticSweep = { admitted: 1, reused: 2 };

    const measurements: RecoverySweepSummary[] = [];
    const alerts: Array<{ readonly missedPullRequests: number }> = [];
    const sink = {
      recordRecoverySweep: (summary: RecoverySweepSummary) =>
        void measurements.push({ ...summary }),
    };
    const alertSink = (event: { readonly missedPullRequests: number }) =>
      void alerts.push({ ...event });

    const beforeRestart = createSweepReporter(sink, alertSink);
    await beforeRestart(toSweepReport(preRestart));

    const reducedPre = summarizeRecoverySweep(null, toRecoverySweep(preRestart), false);
    const reducedPostFirst = summarizeRecoverySweep(
      reducedPre,
      toRecoverySweep(postRestartFirst),
      false,
    );
    const reducedPostSecond = summarizeRecoverySweep(
      reducedPostFirst,
      toRecoverySweep(postRestartSecond),
      true,
    );

    const afterRestart = createSweepReporter(sink, alertSink);
    await afterRestart(toSweepReport(postRestartFirst));
    await afterRestart(toSweepReport(postRestartSecond));

    expect(measurements).toEqual([reducedPre, reducedPostFirst, reducedPostSecond]);
    expect(reducedPostFirst.twoPositiveEligible).toBe(false);
    expect(reducedPostSecond.twoPositiveEligible).toBe(true);
    expect(alerts).toEqual([{ missedPullRequests: 1 }]);
  });

  it('records only complete counts in the local OpenTelemetry histogram sink', async () => {
    const sweeps: readonly SyntheticSweep[] = [
      { admitted: 0, reused: 1 },
      { admitted: 2, reused: 1 },
      { admitted: 1, reused: 0 },
      { admitted: 5, reused: 2, failed: 1 },
      { admitted: 3, reused: 1 },
      { admitted: 2, reused: 0 },
    ];
    const expected = computeExpectedFromStream(sweeps);
    const completeSweeps = sweeps.filter((entry) => (entry.failed ?? 0) === 0);
    const expectedCount = completeSweeps.length;
    const expectedSum = completeSweeps.reduce((acc, entry) => acc + entry.admitted, 0);

    const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    const reader = new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 60000 });
    const provider = new MeterProvider({ readers: [reader] });
    const health = { invalidMeasurements: 0 };
    const measurements = createRuntimeMeasurements(
      provider.getMeter('sweep-stream-parity'),
      trace.getTracer('sweep-stream-parity'),
      health,
    );

    const alerts: Array<{ readonly missedPullRequests: number }> = [];
    const report = createSweepReporter(measurements, (event) => void alerts.push({ ...event }));

    for (const entry of sweeps) {
      await report(toSweepReport(entry));
    }
    await provider.forceFlush();

    const metric = exporter
      .getMetrics()
      .flatMap((resourceMetric) =>
        resourceMetric.scopeMetrics.flatMap((scopeMetric) => scopeMetric.metrics),
      )
      .find((item) => item.descriptor.name === 'ctr.recovery.sweep.missed_pull_requests');

    expect(health.invalidMeasurements).toBe(0);
    expect(metric?.dataPoints).toHaveLength(1);
    expect(metric?.dataPoints[0]?.attributes).toEqual({});
    expect(metric?.dataPoints[0]?.value).toMatchObject({
      count: expectedCount,
      sum: expectedSum,
    });
    expect(alerts).toEqual(expected.alerts);
    expect(alerts).toHaveLength(expected.adjacentPositivePairCount);

    await provider.shutdown();
  });
});
