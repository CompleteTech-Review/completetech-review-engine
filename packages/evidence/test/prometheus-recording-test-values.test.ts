import { describe, expect, it } from 'vitest';
import {
  comparePrometheusRecordingTestValues,
  type PrometheusRecordingTestCase,
  type PrometheusRecordingTestSnapshot,
} from '../src/prometheus-recording-test-values.js';

const testCase = (overrides: Record<string, unknown> = {}) => ({
  id: 'case-a',
  file: 'rules/test.yml',
  line: 12,
  group: 'api',
  evalTime: '1m',
  expression: 'api_requests:rate5m{job="web"}',
  samples: [{ labels: { job: 'web', method: 'GET' }, value: 3 }],
  ...overrides,
});
const snapshot = (
  cases: unknown[] = [testCase()],
  overrides: Record<string, unknown> = {},
): PrometheusRecordingTestSnapshot =>
  ({
    status: 'complete',
    cases: cases as PrometheusRecordingTestCase[],
    ...overrides,
  }) as PrometheusRecordingTestSnapshot;
const compare = (before = [testCase()], after = [testCase()]) =>
  comparePrometheusRecordingTestValues({ before: snapshot(before), after: snapshot(after) });

describe('offline Prometheus recording test expected values', () => {
  it('matches reordered labels and reports a changed numeric expectation with both locations', () => {
    const result = compare(
      [testCase()],
      [
        testCase({
          line: 28,
          samples: [{ labels: { method: 'GET', job: 'web' }, value: -4 }],
        }),
      ],
    );
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        kind: 'value_changed',
        beforeLocation: { file: 'rules/test.yml', line: 12 },
        afterLocation: { file: 'rules/test.yml', line: 28 },
        beforeValue: 3,
        afterValue: -4,
      }),
    ]);
  });

  it('separates removed series and keeps multiple series and evaluation times distinct', () => {
    const result = compare(
      [
        testCase({
          samples: [
            { labels: { job: 'web', method: 'GET' }, value: 3 },
            { labels: { job: 'web', method: 'POST' }, value: 8 },
          ],
        }),
        testCase({ id: 'case-b', evalTime: '2m', samples: [{ labels: { job: 'web' }, value: 5 }] }),
      ],
      [
        testCase({ samples: [{ labels: { job: 'web' }, value: 3 }] }),
        testCase({ id: 'case-b', evalTime: '2m', samples: [{ labels: { job: 'web' }, value: 5 }] }),
      ],
    );
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        kind: 'series_removed',
        evalTime: '1m',
        beforeValue: 3,
        beforeLocation: { file: 'rules/test.yml', line: 12 },
        afterLocation: { file: 'rules/test.yml', line: 12 },
      }),
      expect.objectContaining({ kind: 'series_removed', evalTime: '1m', beforeValue: 8 }),
    ]);
  });

  it('marks compound expressions, unsupported sample kinds and removed tests inconclusive', () => {
    const compound = testCase({
      expression: 'sum(api_requests:rate5m)',
      samples: [{ labels: {}, value: 1 }],
    });
    const removed = testCase({ id: 'removed', evalTime: '3m' });
    const histogram = testCase({
      id: 'hist',
      evalTime: '4m',
      samples: [{ labels: {}, value: { kind: 'histogram' } }],
    });
    const result = compare([compound, removed, histogram], [compound, histogram]);
    expect(result.inconclusive.map(({ reason }) => reason).sort()).toEqual([
      'sample_kind_unsupported',
      'test_removed',
      'unsupported_expression',
    ]);
  });

  it('rejects malformed, ambiguous and oversized normalized inputs', () => {
    expect(() => compare([testCase({ line: 0 })])).toThrow();
    expect(() => compare([testCase({ samples: [{ labels: {}, value: Number.NaN }] })])).toThrow();
    expect(() => compare([testCase(), testCase()])).toThrow();
    expect(() =>
      compare(
        [testCase({ expression: 'api_requests:rate5m + 1' })],
        [testCase({ expression: 'api_requests:rate5m + 1' })],
      ),
    ).not.toThrow();
    expect(() =>
      comparePrometheusRecordingTestValues({
        before: snapshot(Array(10_001).fill(testCase())),
        after: snapshot([]),
      }),
    ).toThrow();
    expect(
      comparePrometheusRecordingTestValues({ before: { status: 'incomplete' }, after: snapshot() }),
    ).toMatchObject({ status: 'incomplete' });
  });
});
