import { describe, expect, it } from 'vitest';
import {
  PROMETHEUS_RECORDING_TEST_LABELSETS_VERSION,
  comparePrometheusRecordingTestLabelsets,
  type PrometheusRecordingTestCase,
} from '../src/prometheus-recording-test-labelsets.js';

const testCase = (
  overrides: Partial<PrometheusRecordingTestCase> = {},
): PrometheusRecordingTestCase => ({
  testId: 'requests-smoke',
  evaluationTime: '2026-06-01T00:00:00Z',
  recordingRule: 'job:http_requests:rate5m',
  samples: [
    { labels: { job: 'api', method: 'GET' }, value: 4 },
    { labels: { job: 'worker', method: 'GET' }, value: 4 },
  ],
  ...overrides,
});
const complete = (cases: readonly PrometheusRecordingTestCase[]) => ({
  status: 'complete' as const,
  cases,
});
const compare = (
  before: readonly PrometheusRecordingTestCase[],
  after: readonly PrometheusRecordingTestCase[],
) => comparePrometheusRecordingTestLabelsets({ before: complete(before), after: complete(after) });

describe('offline Prometheus recording test labelset comparison', () => {
  it('finds a dropped series even when another series with the same value survives', () => {
    expect(
      compare(
        [testCase()],
        [testCase({ samples: [{ labels: { method: 'GET', job: 'worker' }, value: 4 }] })],
      ),
    ).toEqual({
      validatorVersion: PROMETHEUS_RECORDING_TEST_LABELSETS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'compared',
      losses: [
        {
          testId: 'requests-smoke',
          evaluationTime: '2026-06-01T00:00:00Z',
          recordingRule: 'job:http_requests:rate5m',
          labelKeys: ['job', 'method'],
        },
      ],
    });
  });

  it('normalizes reordered label maps and expectation order', () => {
    const before = testCase();
    const after = testCase({
      samples: [
        { labels: { method: 'GET', job: 'worker' }, value: 4 },
        { labels: { method: 'GET', job: 'api' }, value: 4 },
      ],
    });
    expect(compare([before], [after]).losses).toEqual([]);
  });

  it('does not report a value-only change or duplicated expectations as a labelset loss', () => {
    const duplicate = testCase({
      samples: [
        { labels: { job: 'api', method: 'GET' }, value: 4 },
        { labels: { method: 'GET', job: 'api' }, value: 4 },
      ],
    });
    const changed = testCase({ samples: [{ labels: { method: 'GET', job: 'api' }, value: 9 }] });
    expect(compare([duplicate], [changed]).losses).toEqual([]);
  });

  it('pairs by explicit test identity, evaluation instant, and recording rule', () => {
    const base = testCase();
    const sameAtOtherTime = testCase({ evaluationTime: '2026-06-02T00:00:00Z', samples: [] });
    const renamed = testCase({ recordingRule: 'job:http_requests:rate1m', samples: [] });
    const otherTest = testCase({ testId: 'other-case', samples: [] });
    expect(compare([base], [sameAtOtherTime, renamed, otherTest]).losses).toEqual([]);
  });

  it('returns incomplete without findings when either input is partial', () => {
    expect(
      comparePrometheusRecordingTestLabelsets({
        before: complete([testCase()]),
        after: { status: 'partial' },
      }),
    ).toMatchObject({ evidenceCeiling: 'static_tool', status: 'incomplete', losses: [] });
  });

  it('rejects duplicate case identities and malformed normalized input', () => {
    expect(() => compare([testCase(), testCase()], [])).toThrow('invalid normalized input');
    expect(() =>
      compare([testCase({ samples: [{ labels: { bad: 3 } as never, value: 2 }] })], []),
    ).toThrow('invalid normalized input');
  });
});
