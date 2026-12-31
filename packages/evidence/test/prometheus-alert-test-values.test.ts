import { describe, expect, it } from 'vitest';
import {
  comparePrometheusAlertTestValues,
  type PrometheusAlertTestCase,
  type PrometheusAlertTestInventory,
} from '../src/prometheus-alert-test-values.js';

const testCase = (overrides: Partial<PrometheusAlertTestCase> = {}): PrometheusAlertTestCase => ({
  id: 'latency-test',
  evaluationTime: '2026-01-01T00:00:00Z',
  alerts: [
    {
      alert: 'HighLatency',
      labels: { service: 'api', instance: 'a' },
      sampleValueAnnotations: ['description'],
      ambiguousAnnotations: [],
      expectedAnnotations: { description: 'value 3.5', summary: 'API is slow' },
    },
  ],
  ...overrides,
});

const complete = (cases: readonly PrometheusAlertTestCase[]): PrometheusAlertTestInventory => ({
  status: 'complete',
  cases,
});

const compare = (
  baseCases: readonly PrometheusAlertTestCase[],
  headCases: readonly PrometheusAlertTestCase[],
) => comparePrometheusAlertTestValues({ base: complete(baseCases), head: complete(headCases) });

describe('offline Prometheus alert test value assertions', () => {
  it('reports loss of the expected annotation while preserving evidence for another annotation', () => {
    const head = testCase({
      alerts: [
        {
          alert: 'HighLatency',
          labels: { instance: 'a', service: 'api' },
          sampleValueAnnotations: ['description'],
          ambiguousAnnotations: [],
          expectedAnnotations: { summary: 'API is slow' },
        },
      ],
    });
    expect(compare([testCase()], [head])).toEqual({
      validatorVersion: '1.0.0',
      evidenceCeiling: 'static_tool',
      status: 'compared',
      diagnostics: [
        {
          code: 'missing-sample-value-expectation',
          testId: 'latency-test',
          evaluationTime: '2026-01-01T00:00:00Z',
          alert: 'HighLatency',
          labels: { instance: 'a', service: 'api' },
          annotation: 'description',
          otherExpectedAnnotations: ['summary'],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('keeps two instances with the same alert name distinct by label set', () => {
    const base = testCase({
      alerts: [
        testCase().alerts[0]!,
        {
          ...testCase().alerts[0]!,
          labels: { service: 'api', instance: 'b' },
        },
      ],
    });
    const head = testCase({
      alerts: [
        base.alerts[0]!,
        { ...base.alerts[1]!, expectedAnnotations: { summary: 'API is slow' } },
      ],
    });
    const result = compare([base], [head]);
    expect(result.status).toBe('compared');
    if (result.status === 'compared') {
      expect(result.diagnostics).toHaveLength(1);
      expect(result.diagnostics[0]?.labels).toEqual({ instance: 'b', service: 'api' });
    }
  });

  it('does not match a test whose evaluation instant changed', () => {
    const result = compare([testCase()], [testCase({ evaluationTime: '2026-01-01T00:01:00Z' })]);
    expect(result).toMatchObject({ status: 'compared', diagnostics: [] });
  });

  it('keeps intact expected values clean and reports ambiguous template parsing as inconclusive', () => {
    expect(compare([testCase()], [testCase()])).toMatchObject({
      status: 'compared',
      diagnostics: [],
    });
    const ambiguous = testCase({
      alerts: [
        {
          ...testCase().alerts[0]!,
          sampleValueAnnotations: [],
          ambiguousAnnotations: ['description'],
          expectedAnnotations: { summary: 'API is slow' },
        },
      ],
    });
    expect(compare([testCase()], [ambiguous])).toMatchObject({
      status: 'compared',
      diagnostics: [
        {
          code: 'ambiguous-sample-value-reference',
          annotation: 'description',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('returns incomplete for partial inventories and validates bounded normalized inputs', () => {
    expect(
      comparePrometheusAlertTestValues({
        base: { status: 'omitted' },
        head: complete([testCase()]),
      }),
    ).toEqual({
      validatorVersion: '1.0.0',
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable: ['base'],
      diagnostics: [],
    });
    expect(() => compare([testCase()], [testCase({ id: '../bad' })])).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      compare([testCase()], [testCase({ alerts: [testCase().alerts[0]!, testCase().alerts[0]!] })]),
    ).toThrow('invalid normalized input');
  });
});
