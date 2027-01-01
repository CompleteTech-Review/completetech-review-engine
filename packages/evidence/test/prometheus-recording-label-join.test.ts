import { describe, expect, it } from 'vitest';
import {
  PROMETHEUS_RECORDING_LABEL_JOIN_VERSION,
  comparePrometheusRecordingLabelJoin,
  type PrometheusAlertRuleObservation,
  type PrometheusRecordingLabelJoinInventory,
  type PrometheusRecordingRuleObservation,
} from '../src/prometheus-recording-label-join.js';

const producer = (
  overrides: Partial<PrometheusRecordingRuleObservation> = {},
): PrometheusRecordingRuleObservation => ({
  group: 'recording-api',
  rule: 'requests-rate',
  metric: 'http_requests:rate5m',
  labels: [
    { name: 'env', value: 'prod-sample-value' },
    { name: 'region', value: 'us' },
  ],
  labelsComplete: true,
  location: { file: 'rules/recording.yml', line: 10 },
  ...overrides,
});

const alert = (
  overrides: Partial<PrometheusAlertRuleObservation> = {},
): PrometheusAlertRuleObservation => ({
  group: 'alert-api',
  rule: 'high-errors',
  metric: 'http_requests:rate5m',
  matchers: [{ op: '=', name: 'env', value: 'prod-sample-value' }],
  selectorComplete: true,
  location: { file: 'rules/alerts.yml', line: 20 },
  ...overrides,
});

const complete = (
  recordings: readonly PrometheusRecordingRuleObservation[],
  alerts: readonly PrometheusAlertRuleObservation[],
): PrometheusRecordingLabelJoinInventory => ({
  status: 'complete',
  recordings,
  alerts,
});

const validProvenance = {
  toolName: 'promtool',
  toolVersion: '3.2.1',
  tier: 0 as const,
};

describe('comparePrometheusRecordingLabelJoin', () => {
  it('flags a newly contradictory exact equality matcher without exposing sample values', () => {
    const result = comparePrometheusRecordingLabelJoin({
      base: complete([producer()], [alert()]),
      head: complete(
        [producer({ location: { file: 'rules/recording.yml', line: 14 } })],
        [
          alert({
            matchers: [{ op: '=', name: 'env', value: 'staging-secret-value' }],
            location: { file: 'rules/alerts.yml', line: 24 },
          }),
        ],
      ),
    });

    expect(result).toEqual({
      validatorVersion: PROMETHEUS_RECORDING_LABEL_JOIN_VERSION,
      status: 'compared',
      contradictions: [
        {
          code: 'contradictory-recording-label-join',
          group: 'alert-api',
          rule: 'high-errors',
          metric: 'http_requests:rate5m',
          conflictingLabels: ['env'],
          alertLocations: {
            base: { file: 'rules/alerts.yml', line: 20 },
            head: { file: 'rules/alerts.yml', line: 24 },
          },
          producerLocations: [{ file: 'rules/recording.yml', line: 14 }],
        },
      ],
      skippedIncomplete: 0,
      skippedNonExactMatchers: 0,
    });
    expect(JSON.stringify(result)).not.toContain('staging-secret-value');
    expect(JSON.stringify(result)).not.toContain('prod-sample-value');
    expect(result).not.toHaveProperty('evidenceLevel');
  });

  it('sets evidenceLevel to static_tool only when valid trusted provenance is supplied', () => {
    const withProvenance = comparePrometheusRecordingLabelJoin({
      base: complete([producer()], [alert()]),
      head: complete([producer()], [alert({ matchers: [{ op: '=', name: 'env', value: 'qa' }] })]),
      provenance: validProvenance,
    });
    expect(withProvenance.evidenceLevel).toBe('static_tool');

    expect(() =>
      comparePrometheusRecordingLabelJoin({
        base: complete([producer()], [alert()]),
        head: complete([producer()], [alert()]),
        provenance: { toolName: '', toolVersion: '1.0.0', tier: 0 },
      }),
    ).toThrow(/invalid_provenance/);
  });

  it('flags only when every complete candidate producer is ruled out across multiple producers', () => {
    const prodA = producer({
      rule: 'prod-us',
      labels: [{ name: 'env', value: 'prod-sample-value' }],
      location: { file: 'rules/a.yml', line: 12 },
    });
    const prodB = producer({
      rule: 'staging-us',
      labels: [{ name: 'env', value: 'staging' }],
      location: { file: 'rules/b.yml', line: 8 },
    });

    const result = comparePrometheusRecordingLabelJoin({
      base: complete([prodA, prodB], [alert()]),
      head: complete(
        [prodA, prodB],
        [alert({ matchers: [{ op: '=', name: 'env', value: 'canary' }] })],
      ),
    });

    expect(result.status).toBe('compared');
    expect(result.contradictions).toEqual([
      expect.objectContaining({
        group: 'alert-api',
        rule: 'high-errors',
        conflictingLabels: ['env'],
        producerLocations: [
          { file: 'rules/a.yml', line: 12 },
          { file: 'rules/b.yml', line: 8 },
        ],
      }),
    ]);
  });

  it('does not flag when at least one producer survives', () => {
    const prodA = producer({
      rule: 'prod-us',
      labels: [{ name: 'env', value: 'prod-sample-value' }],
    });
    const prodB = producer({
      rule: 'staging-us',
      labels: [{ name: 'env', value: 'staging' }],
      location: { file: 'rules/b.yml', line: 8 },
    });

    const result = comparePrometheusRecordingLabelJoin({
      base: complete([prodA, prodB], [alert()]),
      head: complete(
        [prodA, prodB],
        [alert({ matchers: [{ op: '=', name: 'env', value: 'staging' }] })],
      ),
    });

    expect(result.status).toBe('compared');
    expect(result.contradictions).toEqual([]);
  });

  it('detects changed selectors that add a newly contradictory exact equality matcher', () => {
    const result = comparePrometheusRecordingLabelJoin({
      base: complete(
        [producer()],
        [alert({ matchers: [{ op: '=', name: 'env', value: 'prod-sample-value' }] })],
      ),
      head: complete(
        [producer()],
        [
          alert({
            matchers: [
              { op: '=', name: 'env', value: 'prod-sample-value' },
              { op: '=', name: 'region', value: 'eu' },
            ],
          }),
        ],
      ),
    });

    expect(result.contradictions).toEqual([
      expect.objectContaining({
        conflictingLabels: ['region'],
      }),
    ]);
  });

  it('does not flag pre-existing contradictions that already failed in base', () => {
    const badAlert = alert({ matchers: [{ op: '=', name: 'env', value: 'canary' }] });
    const result = comparePrometheusRecordingLabelJoin({
      base: complete([producer()], [badAlert]),
      head: complete([producer()], [badAlert]),
    });

    expect(result.status).toBe('compared');
    expect(result.contradictions).toEqual([]);
  });

  it('does not flag when label information is missing or a candidate producer is incomplete', () => {
    const missingLabelProducer = producer({ labels: [] });
    const missingResult = comparePrometheusRecordingLabelJoin({
      base: complete([missingLabelProducer], [alert()]),
      head: complete(
        [missingLabelProducer],
        [alert({ matchers: [{ op: '=', name: 'env', value: 'staging' }] })],
      ),
    });
    expect(missingResult.contradictions).toEqual([]);

    const incompleteProducer = producer({
      rule: 'dynamic',
      labels: [{ name: 'env', value: 'prod-sample-value' }],
      labelsComplete: false,
    });
    const incompleteResult = comparePrometheusRecordingLabelJoin({
      base: complete([producer()], [alert()]),
      head: complete(
        [producer(), incompleteProducer],
        [alert({ matchers: [{ op: '=', name: 'env', value: 'staging' }] })],
      ),
    });
    expect(incompleteResult.status).toBe('compared');
    expect(incompleteResult.contradictions).toEqual([]);
    if (incompleteResult.status === 'compared') {
      expect(incompleteResult.skippedIncomplete).toBe(1);
    }
  });

  it('does not evaluate regex or inequality matchers as contradictions', () => {
    const result = comparePrometheusRecordingLabelJoin({
      base: complete([producer()], [alert({ matchers: [{ op: '=~', name: 'env' }] })]),
      head: complete([producer()], [alert({ matchers: [{ op: '=~', name: 'env' }] })]),
    });

    expect(result.status).toBe('compared');
    expect(result.contradictions).toEqual([]);
    if (result.status === 'compared') {
      expect(result.skippedNonExactMatchers).toBe(2);
    }

    const withExactAndRegex = comparePrometheusRecordingLabelJoin({
      base: complete(
        [producer()],
        [
          alert({
            matchers: [
              { op: '=', name: 'env', value: 'prod-sample-value' },
              { op: '!=', name: 'region' },
            ],
          }),
        ],
      ),
      head: complete(
        [producer()],
        [
          alert({
            matchers: [
              { op: '=', name: 'env', value: 'staging' },
              { op: '!~', name: 'region' },
            ],
          }),
        ],
      ),
    });
    expect(withExactAndRegex.contradictions).toEqual([
      expect.objectContaining({
        conflictingLabels: ['env'],
      }),
    ]);
  });

  it('returns incomplete when either normalized inventory is omitted or parse_failed', () => {
    const omitted = comparePrometheusRecordingLabelJoin({
      base: { status: 'omitted' },
      head: complete([producer()], [alert()]),
    });
    expect(omitted).toEqual({
      validatorVersion: PROMETHEUS_RECORDING_LABEL_JOIN_VERSION,
      status: 'incomplete',
      unavailable: ['base'],
      contradictions: [],
      skippedIncomplete: 0,
      skippedNonExactMatchers: 0,
    });

    const parseFailed = comparePrometheusRecordingLabelJoin({
      base: complete([producer()], [alert()]),
      head: { status: 'parse_failed' },
    });
    expect(parseFailed).toEqual({
      validatorVersion: PROMETHEUS_RECORDING_LABEL_JOIN_VERSION,
      status: 'incomplete',
      unavailable: ['head'],
      contradictions: [],
      skippedIncomplete: 0,
      skippedNonExactMatchers: 0,
    });
  });

  it('ignores unrelated metrics, removed recording metrics, and null-metric alerts', () => {
    const otherProducer = producer({
      rule: 'other-rule',
      metric: 'other_metric:rate5m',
      labels: [{ name: 'env', value: 'other' }],
    });
    const nullMetricAlert = alert({
      rule: 'complex-expr',
      metric: null,
      matchers: [{ op: '=', name: 'env', value: 'staging' }],
    });
    const missingMetricAlert = alert({
      rule: 'dropped-metric',
      metric: 'deleted_metric:rate5m',
      matchers: [{ op: '=', name: 'env', value: 'staging' }],
    });

    const result = comparePrometheusRecordingLabelJoin({
      base: complete([producer(), otherProducer], [alert(), nullMetricAlert, missingMetricAlert]),
      head: complete(
        [producer(), otherProducer],
        [
          alert({ matchers: [{ op: '=', name: 'env', value: 'prod-sample-value' }] }),
          nullMetricAlert,
          missingMetricAlert,
        ],
      ),
    });

    expect(result.status).toBe('compared');
    expect(result.contradictions).toEqual([]);
  });

  it('rejects duplicate stable references, invalid paths, and produces deterministic order', () => {
    const prodA = producer({ rule: 'r-a', location: { file: 'rules/b.yml', line: 2 } });
    const prodB = producer({ rule: 'r-b', location: { file: 'rules/a.yml', line: 9 } });
    const alertA = alert({ rule: 'a-1' });
    const alertB = alert({ rule: 'a-2' });

    const forward = comparePrometheusRecordingLabelJoin({
      base: complete([prodA, prodB], [alertA, alertB]),
      head: complete(
        [prodA, prodB],
        [alertA, alertB].map((item) => ({
          ...item,
          matchers: [{ op: '=', name: 'env', value: 'staging' }],
        })),
      ),
    });
    const reversed = comparePrometheusRecordingLabelJoin({
      base: complete([prodB, prodA], [alertB, alertA]),
      head: complete(
        [prodB, prodA],
        [alertB, alertA].map((item) => ({
          ...item,
          matchers: [{ op: '=', name: 'env', value: 'staging' }],
        })),
      ),
    });
    expect(forward).toEqual(reversed);

    expect(() =>
      comparePrometheusRecordingLabelJoin({
        base: complete([prodA, prodA], [alertA]),
        head: complete([prodA], [alertA]),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      comparePrometheusRecordingLabelJoin({
        base: complete([producer({ location: { file: '../escape.yml', line: 1 } })], [alertA]),
        head: complete([prodA], [alertA]),
      }),
    ).toThrow('invalid normalized input');
  });
});
