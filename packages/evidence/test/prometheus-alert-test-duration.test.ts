import { describe, expect, it } from 'vitest';
import {
  comparePrometheusAlertTestDuration,
  type PrometheusAlertTestDurationCase,
} from '../src/prometheus-alert-test-duration.js';

const testCase = (
  overrides: Partial<PrometheusAlertTestDurationCase> = {},
): PrometheusAlertTestDurationCase => ({
  id: 'case-a',
  source: { file: 'rules/alerts.yml', line: 12 },
  startMs: 0,
  sampleIntervalMs: 1_000,
  series: [
    { id: 'long', availability: 'supplied', sampleCount: 3 },
    { id: 'short', availability: 'supplied', sampleCount: 2 },
  ],
  evaluations: [
    { offsetMs: 0, requiredSeries: ['long', 'short'] },
    { offsetMs: 2_000, requiredSeries: ['long'] },
    { offsetMs: 3_000, requiredSeries: ['short'] },
  ],
  ...overrides,
});
const compare = (...cases: PrometheusAlertTestDurationCase[]) =>
  comparePrometheusAlertTestDuration({ cases });

describe('Prometheus alert test duration', () => {
  it('accepts the exact last sample and the first sample at zero', () => {
    const result = compare(testCase());
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.cases[0]?.evaluations).toEqual([
      {
        offsetMs: 0,
        beyondHorizon: [],
        incompleteSeries: [],
        absentSeries: [],
        missingAssociations: [],
      },
      {
        offsetMs: 2_000,
        beyondHorizon: [],
        incompleteSeries: [],
        absentSeries: [],
        missingAssociations: [],
      },
      {
        offsetMs: 3_000,
        beyondHorizon: ['short'],
        incompleteSeries: [],
        absentSeries: [],
        missingAssociations: [],
      },
    ]);
  });

  it('keeps shorter siblings and missing, incomplete, and intentionally absent inputs distinct', () => {
    const result = compare(
      testCase({
        series: [
          { id: 'required', availability: 'supplied', sampleCount: 1 },
          { id: 'partial', availability: 'incomplete' },
          { id: 'omitted', availability: 'absent' },
        ],
        evaluations: [
          { offsetMs: 5, requiredSeries: ['required', 'partial', 'omitted', 'unlinked'] },
        ],
      }),
    );
    expect(result.cases[0]?.evaluations[0]).toEqual({
      offsetMs: 5,
      beyondHorizon: ['required'],
      incompleteSeries: ['partial'],
      absentSeries: ['omitted'],
      missingAssociations: ['unlinked'],
    });
  });

  it('preserves repeated evaluation points and is deterministic under input reordering', () => {
    const a = testCase({
      evaluations: [
        { offsetMs: 1_000, requiredSeries: ['short'] },
        { offsetMs: 1_000, requiredSeries: ['long'] },
      ],
    });
    const b = testCase({ id: 'case-b', evaluations: [{ offsetMs: 0, requiredSeries: ['long'] }] });
    expect(compare(a, b)).toEqual(compare(b, a));
    expect(compare(testCase({ evaluations: [...a.evaluations].reverse() }))).toEqual(compare(a));
    expect(compare(a).cases[0]?.evaluations).toHaveLength(2);
  });

  it('uses safe integer arithmetic for large timestamps and rejects malformed bounds', () => {
    const result = compare(
      testCase({
        startMs: Number.MAX_SAFE_INTEGER,
        evaluations: [{ offsetMs: Number.MAX_SAFE_INTEGER, requiredSeries: ['long'] }],
      }),
    );
    expect(result.cases[0]?.evaluations[0]?.beyondHorizon).toEqual(['long']);
    expect(() => compare(testCase({ sampleIntervalMs: 0 }))).toThrow();
    expect(() =>
      compare(
        testCase({
          series: [{ id: 'bad', availability: 'supplied', sampleCount: Number.MAX_SAFE_INTEGER }],
          evaluations: [{ offsetMs: Number.MAX_SAFE_INTEGER, requiredSeries: ['bad'] }],
        }),
      ),
    ).not.toThrow();
  });
});
