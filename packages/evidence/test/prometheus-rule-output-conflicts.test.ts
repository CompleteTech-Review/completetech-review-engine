import { describe, expect, it } from 'vitest';
import { comparePrometheusRuleOutputConflicts } from '../src/prometheus-rule-output-conflicts.js';

const instant = '2026-06-01T12:00:00Z';
const output = (overrides: Record<string, unknown> = {}) => ({
  evaluationInstant: instant,
  namespace: 'production',
  metric: 'api_requests:rate5m',
  labels: { service: 'api', region: 'east' },
  group: 'api-recordings',
  rule: 'api_requests:rate5m',
  file: 'rules/api.yml',
  line: 8,
  ...overrides,
});
const complete = (observations: readonly ReturnType<typeof output>[]) => ({
  status: 'complete' as const,
  observations,
});
const compare = (observations: readonly ReturnType<typeof output>[], evaluationInstant = instant) =>
  comparePrometheusRuleOutputConflicts({ evaluationInstant, outputs: complete(observations) });

describe('offline Prometheus recording rule output conflicts', () => {
  it('canonicalizes label order while preserving distinct label values', () => {
    const result = compare([
      output(),
      output({
        group: 'api-recordings-copy',
        file: 'rules/copy.yml',
        line: 19,
        labels: { region: 'east', service: 'api' },
      }),
    ]);
    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0]?.labels).toEqual({ region: 'east', service: 'api' });
    expect(
      compare([
        output(),
        output({
          group: 'other',
          file: 'rules/other.yml',
          line: 4,
          labels: { service: 'api', region: 'west' },
        }),
      ]).status,
    ).toBe('compared');
    const distinct = compare([
      output(),
      output({
        group: 'other',
        file: 'rules/other.yml',
        line: 4,
        labels: { service: 'api', region: 'west' },
      }),
    ]);
    if (distinct.status !== 'compared') return;
    expect(distinct.conflicts).toEqual([]);
  });

  it('only joins observations at the caller supplied evaluation instant', () => {
    const result = compare([
      output(),
      output({
        evaluationInstant: '2026-06-01T12:01:00Z',
        group: 'later',
        file: 'rules/later.yml',
        line: 5,
      }),
    ]);
    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.conflicts).toEqual([]);
  });

  it('keeps caller supplied namespaces separate', () => {
    const result = compare([
      output(),
      output({ namespace: 'staging', group: 'staging-api', file: 'rules/staging.yml', line: 3 }),
    ]);
    if (result.status !== 'compared') throw new Error('expected comparison');
    expect(result.conflicts).toEqual([]);
  });

  it('reports all distinct producers and counts repeated records from one producer once', () => {
    const first = output();
    const result = compare([
      first,
      { ...first, labels: { region: 'east', service: 'api' } },
      output({ group: 'copy-one', file: 'rules/one.yml', line: 20 }),
      output({ group: 'copy-two', file: 'rules/two.yml', line: 30 }),
    ]);
    if (result.status !== 'compared') throw new Error('expected comparison');
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0]?.producers).toHaveLength(3);
    expect(result.conflicts[0]?.producers[0]).toMatchObject({ repeatedRecords: 1 });
  });

  it('does not report a collision after one producer corrects its output labels', () => {
    const result = compare([
      output(),
      output({
        group: 'copy',
        file: 'rules/copy.yml',
        line: 9,
        labels: { service: 'api', region: 'west' },
      }),
    ]);
    if (result.status !== 'compared') throw new Error('expected comparison');
    expect(result.conflicts).toEqual([]);
  });

  it('retains incomplete status when caller output labels are unavailable', () => {
    expect(
      comparePrometheusRuleOutputConflicts({
        evaluationInstant: instant,
        outputs: { status: 'labels_unavailable' },
      }),
    ).toMatchObject({ status: 'incomplete', unavailable: ['labels'] });
  });
});
