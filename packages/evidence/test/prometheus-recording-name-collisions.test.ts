import { describe, expect, it } from 'vitest';
import {
  PROMETHEUS_RECORDING_NAME_COLLISIONS_VERSION,
  comparePrometheusRecordingNameCollisions,
  type PrometheusRecordingNameRuleDeclaration,
} from '../src/prometheus-recording-name-collisions.js';

const rule = (
  overrides: Partial<PrometheusRecordingNameRuleDeclaration> = {},
): PrometheusRecordingNameRuleDeclaration => ({
  source: 'production',
  group: 'api',
  metric: 'job:http_requests:rate5m',
  labels: [{ name: 'service', value: 'api' }],
  file: 'rules/api.yml',
  line: 12,
  ...overrides,
});

const complete = (rules: readonly PrometheusRecordingNameRuleDeclaration[]) => ({
  status: 'complete' as const,
  rules,
});

const compare = (
  base: readonly PrometheusRecordingNameRuleDeclaration[],
  head: readonly PrometheusRecordingNameRuleDeclaration[],
) => comparePrometheusRecordingNameCollisions({ base: complete(base), head: complete(head) });

describe('offline Prometheus recording name collisions', () => {
  it('finds new producers independent of input order and retains group and rule locations', () => {
    const first = rule({ group: 'api-a', file: 'rules/a.yml', line: 4 });
    const second = rule({ group: 'api-b', file: 'rules/b.yml', line: 9 });
    const expected = {
      validatorVersion: PROMETHEUS_RECORDING_NAME_COLLISIONS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'compared',
      newCollisions: [
        {
          source: 'production',
          metric: 'job:http_requests:rate5m',
          labels: { service: 'api' },
          producerCount: 2,
          locations: [
            { group: 'api-a', file: 'rules/a.yml', line: 4 },
            { group: 'api-b', file: 'rules/b.yml', line: 9 },
          ],
          locationsTruncated: false,
        },
      ],
      totalNewCollisionGroups: 1,
      truncated: false,
    };
    expect(compare([], [first, second])).toEqual(expected);
    expect(compare([], [second, first])).toEqual(expected);
  });

  it('uses metric and exact label values to distinguish output series', () => {
    const result = compare(
      [],
      [
        rule({ file: 'rules/a.yml', labels: [{ name: 'service', value: 'api' }] }),
        rule({ file: 'rules/b.yml', labels: [{ name: 'service', value: 'worker' }] }),
        rule({ file: 'rules/c.yml', metric: 'other_metric' }),
      ],
    );
    expect(result.status).toBe('compared');
    expect(result.newCollisions).toEqual([]);
  });

  it('does not report a pre-existing collision unchanged', () => {
    const existing = [
      rule({ group: 'a', file: 'rules/a.yml', line: 1 }),
      rule({ group: 'b', file: 'rules/b.yml', line: 2 }),
    ];
    expect(compare(existing, existing).newCollisions).toEqual([]);
  });

  it('reports all producers when multiple rules join one colliding output', () => {
    const result = compare(
      [],
      [
        rule({ group: 'a', file: 'rules/a.yml', line: 1 }),
        rule({ group: 'b', file: 'rules/b.yml', line: 2 }),
        rule({ group: 'c', file: 'rules/c.yml', line: 3 }),
      ],
    );
    expect(result.newCollisions[0]).toMatchObject({ producerCount: 3 });
    expect(result.newCollisions[0]?.locations).toHaveLength(3);
  });

  it('returns uncertain for dynamic labels without asserting an overlap', () => {
    const result = compare(
      [],
      [
        rule({ labels: [{ name: 'service', value: '{{ $labels.service }}' }] }),
        rule({ group: 'worker', file: 'rules/worker.yml' }),
      ],
    );
    expect(result).toMatchObject({
      evidenceCeiling: 'static_tool',
      status: 'uncertain',
      reason: 'dynamic_labels',
      newCollisions: [],
    });
  });

  it('returns uncertain when either inventory is incomplete', () => {
    expect(
      comparePrometheusRecordingNameCollisions({
        base: { status: 'omitted' },
        head: complete([]),
      }),
    ).toMatchObject({ status: 'uncertain', reason: 'incomplete_inventory', unavailable: ['base'] });
  });

  it('rejects duplicated inventory records', () => {
    const declaration = rule();
    expect(() => compare([], [declaration, declaration])).toThrow('invalid normalized input');
  });

  it('does not concatenate label pairs into ambiguous identities', () => {
    const result = compare(
      [],
      [
        rule({ file: 'rules/a.yml', labels: [{ name: 'a', value: 'bc' }] }),
        rule({ file: 'rules/b.yml', labels: [{ name: 'ab', value: 'c' }] }),
      ],
    );
    expect(result.newCollisions).toEqual([]);
  });
});
