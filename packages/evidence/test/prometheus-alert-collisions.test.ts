import { describe, expect, it } from 'vitest';
import {
  PROMETHEUS_ALERT_COLLISIONS_VERSION,
  comparePrometheusAlertCollisions,
  type PrometheusAlertRuleDeclaration,
} from '../src/prometheus-alert-collisions.js';

const alert = (
  overrides: Partial<PrometheusAlertRuleDeclaration> = {},
): PrometheusAlertRuleDeclaration => ({
  source: 'production',
  group: 'api',
  kind: 'alert',
  name: 'HighLatency',
  file: 'rules/api.yml',
  line: 12,
  labels: { severity: 'warning', team: 'core' },
  ...overrides,
});

const complete = (rules: readonly PrometheusAlertRuleDeclaration[]) => ({
  status: 'complete' as const,
  rules,
});

const compare = (
  base: readonly PrometheusAlertRuleDeclaration[],
  head: readonly PrometheusAlertRuleDeclaration[],
) => comparePrometheusAlertCollisions({ base: complete(base), head: complete(head) });

describe('offline Prometheus alert collision comparison', () => {
  it('preserves special own label keys in collision output', () => {
    const labels = JSON.parse('{"__proto__":"critical","severity":"high"}') as Record<
      string,
      string
    >;
    const result = compare(
      [],
      [
        alert({ file: 'rules/a.yml', line: 1, labels }),
        alert({ file: 'rules/b.yml', line: 2, labels }),
      ],
    );
    const output = result.newCollisions[0]?.labels;
    expect(result.newCollisions).toHaveLength(1);
    expect(Object.keys(output ?? {})).toEqual(['__proto__', 'severity']);
    expect(Object.getOwnPropertyDescriptor(output, '__proto__')?.value).toBe('critical');
    expect(JSON.stringify(output)).toBe('{"__proto__":"critical","severity":"high"}');
  });

  it('detects a new collision when a distinguishing label is removed and retains both locations', () => {
    const base = [
      alert({ file: 'rules/api-a.yml', line: 10, labels: { severity: 'warning', team: 'core' } }),
      alert({ file: 'rules/api-b.yml', line: 24, labels: { severity: 'warning', team: 'edge' } }),
    ];
    const head = [
      alert({ file: 'rules/api-a.yml', line: 10, labels: { severity: 'warning' } }),
      alert({ file: 'rules/api-b.yml', line: 24, labels: { severity: 'warning' } }),
    ];

    expect(compare(base, head)).toEqual({
      validatorVersion: PROMETHEUS_ALERT_COLLISIONS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'compared',
      newCollisions: [
        {
          source: 'production',
          alert: 'HighLatency',
          labels: { severity: 'warning' },
          declarationCount: 2,
          locations: [
            { group: 'api', file: 'rules/api-a.yml', line: 10 },
            { group: 'api', file: 'rules/api-b.yml', line: 24 },
          ],
          locationsTruncated: false,
        },
      ],
      totalNewCollisionGroups: 1,
      truncated: false,
    });
  });

  it('normalizes reordered labels deterministically', () => {
    const base = [
      alert({
        file: 'rules/api-a.yml',
        line: 10,
        labels: { team: 'core', severity: 'warning' },
      }),
      alert({
        file: 'rules/api-b.yml',
        line: 24,
        labels: { severity: 'warning', team: 'edge' },
      }),
    ];
    const headA = [
      alert({
        file: 'rules/api-a.yml',
        line: 10,
        labels: { env: 'prod', severity: 'warning' },
      }),
      alert({
        file: 'rules/api-b.yml',
        line: 24,
        labels: { severity: 'warning', env: 'prod' },
      }),
    ];
    const headB = [
      alert({
        file: 'rules/api-b.yml',
        line: 24,
        labels: { env: 'prod', severity: 'warning' },
      }),
      alert({
        file: 'rules/api-a.yml',
        line: 10,
        labels: { severity: 'warning', env: 'prod' },
      }),
    ];

    expect(compare(base, headA)).toEqual(compare(base, headB));
    expect(compare(base, headA).newCollisions[0]?.labels).toEqual({
      env: 'prod',
      severity: 'warning',
    });
  });

  it('keeps the same alert and labels in distinct environments separate', () => {
    const base = [
      alert({ source: 'staging', file: 'rules/staging.yml', line: 5 }),
      alert({ source: 'production', file: 'rules/prod.yml', line: 5 }),
    ];
    const head = [
      alert({ source: 'staging', file: 'rules/staging.yml', line: 5 }),
      alert({ source: 'production', file: 'rules/prod.yml', line: 5 }),
    ];

    const result = compare(base, head);
    expect(result.status).toBe('compared');
    expect(result.newCollisions).toEqual([]);
    expect(result.totalNewCollisionGroups).toBe(0);
  });

  it('does not report an existing collision unchanged between base and head', () => {
    const existing = [
      alert({ group: 'api-v1', file: 'rules/v1.yml', line: 8, labels: { severity: 'critical' } }),
      alert({ group: 'api-v2', file: 'rules/v2.yml', line: 16, labels: { severity: 'critical' } }),
    ];

    const result = compare(existing, existing);
    expect(result.status).toBe('compared');
    expect(result.newCollisions).toEqual([]);
  });

  it('treats a newly joining declaration inside an existing collision group as a new collision', () => {
    const base = [
      alert({ group: 'api-v1', file: 'rules/v1.yml', line: 8, labels: { severity: 'critical' } }),
      alert({ group: 'api-v2', file: 'rules/v2.yml', line: 16, labels: { severity: 'critical' } }),
      alert({
        group: 'api-v3',
        file: 'rules/v3.yml',
        line: 32,
        labels: { severity: 'critical', team: 'ops' },
      }),
    ];
    const head = [
      alert({ group: 'api-v1', file: 'rules/v1.yml', line: 8, labels: { severity: 'critical' } }),
      alert({ group: 'api-v2', file: 'rules/v2.yml', line: 16, labels: { severity: 'critical' } }),
      alert({ group: 'api-v3', file: 'rules/v3.yml', line: 32, labels: { severity: 'critical' } }),
    ];

    const result = compare(base, head);
    expect(result.status).toBe('compared');
    expect(result.newCollisions).toHaveLength(1);
    expect(result.newCollisions[0]?.declarationCount).toBe(3);
  });

  it('reports a new declaration joining a collision when another declaration leaves', () => {
    const base = [
      alert({ group: 'g1', file: 'rules/g1.yml', line: 8, labels: { severity: 'critical' } }),
      alert({ group: 'g2', file: 'rules/g2.yml', line: 16, labels: { severity: 'critical' } }),
    ];
    const head = [
      alert({ group: 'g1', file: 'rules/g1.yml', line: 8, labels: { severity: 'critical' } }),
      alert({ group: 'g3', file: 'rules/g3.yml', line: 24, labels: { severity: 'critical' } }),
    ];

    const result = compare(base, head);
    expect(result.status).toBe('compared');
    expect(result.newCollisions).toMatchObject([
      {
        source: 'production',
        alert: 'HighLatency',
        labels: { severity: 'critical' },
        declarationCount: 2,
        locations: [
          { group: 'g1', file: 'rules/g1.yml', line: 8 },
          { group: 'g3', file: 'rules/g3.yml', line: 24 },
        ],
      },
    ]);
  });

  it('treats dynamic label templates as uncertain without reporting collisions', () => {
    const base = [alert({ file: 'rules/api-a.yml', line: 10 })];
    const head = [
      alert({
        file: 'rules/api-a.yml',
        line: 10,
        labels: { severity: 'warning', instance: '{{ $labels.instance }}' },
      }),
      alert({
        file: 'rules/api-b.yml',
        line: 20,
        labels: { severity: 'warning' },
      }),
    ];

    expect(compare(base, head)).toEqual({
      validatorVersion: PROMETHEUS_ALERT_COLLISIONS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'uncertain',
      reason: 'dynamic_labels',
      unavailable: [],
      dynamicDeclarations: [
        {
          side: 'head',
          source: 'production',
          group: 'api',
          alert: 'HighLatency',
          file: 'rules/api-a.yml',
          line: 10,
        },
      ],
      dynamicTruncated: false,
      newCollisions: [],
      totalNewCollisionGroups: 0,
      truncated: false,
    });
  });

  it('treats incomplete, omitted, or parse-failed inventories as uncertain', () => {
    const head = complete([]);
    for (const base of [
      { status: 'omitted' as const },
      { status: 'parse_failed' as const },
      { status: 'incomplete' as const },
    ]) {
      expect(comparePrometheusAlertCollisions({ base, head })).toMatchObject({
        status: 'uncertain',
        reason: 'incomplete_inventory',
        unavailable: ['base'],
        newCollisions: [],
      });
    }
    expect(
      comparePrometheusAlertCollisions({
        base: complete([alert()]),
        head: { status: 'incomplete' },
      }),
    ).toMatchObject({
      status: 'uncertain',
      reason: 'incomplete_inventory',
      unavailable: ['head'],
      newCollisions: [],
    });
  });

  it('returns bounded groups instead of enumerating every pair', () => {
    const base = Array.from({ length: 1_005 }, (_, i) => [
      alert({
        name: `Alert${String(i).padStart(4, '0')}`,
        file: `rules/${i}-a.yml`,
        line: 1,
        labels: { slot: 'a' },
      }),
      alert({
        name: `Alert${String(i).padStart(4, '0')}`,
        file: `rules/${i}-b.yml`,
        line: 1,
        labels: { slot: 'b' },
      }),
    ]).flat();
    const head = Array.from({ length: 1_005 }, (_, i) => [
      alert({
        name: `Alert${String(i).padStart(4, '0')}`,
        file: `rules/${i}-a.yml`,
        line: 1,
        labels: {},
      }),
      alert({
        name: `Alert${String(i).padStart(4, '0')}`,
        file: `rules/${i}-b.yml`,
        line: 1,
        labels: {},
      }),
    ]).flat();

    const result = compare(base, head);
    expect(result.status).toBe('compared');
    expect(result.totalNewCollisionGroups).toBe(1_005);
    expect(result.newCollisions).toHaveLength(1_000);
    expect(result.truncated).toBe(true);
  });

  it('rejects duplicate input identity and malformed normalized inputs', () => {
    const rule = alert();
    expect(() =>
      comparePrometheusAlertCollisions({ base: complete([rule, rule]), head: complete([]) }),
    ).toThrow('invalid normalized input');
    expect(() =>
      comparePrometheusAlertCollisions({
        base: complete([alert({ file: '../escape.yml' })]),
        head: complete([]),
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      comparePrometheusAlertCollisions({
        base: complete([alert({ labels: { 'bad-label': 'value' } })]),
        head: complete([]),
      }),
    ).toThrow('invalid normalized input');
  });

  it('ignores recording rules for collision grouping while keeping them validated', () => {
    const base = [alert({ kind: 'recording', name: 'HighLatency', line: 1 })];
    const head = [
      alert({ kind: 'recording', name: 'HighLatency', line: 1 }),
      alert({ kind: 'alert', name: 'HighLatency', line: 10, labels: { severity: 'warning' } }),
    ];

    const result = compare(base, head);
    expect(result.status).toBe('compared');
    expect(result.newCollisions).toEqual([]);
  });
});
