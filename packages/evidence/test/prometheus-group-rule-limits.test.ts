import { describe, expect, it } from 'vitest';
import {
  PROMETHEUS_GROUP_RULE_LIMITS_VERSION,
  comparePrometheusGroupRuleLimits,
  type PrometheusRuleGroupLimitDeclaration,
} from '../src/prometheus-group-rule-limits.js';

const group = (
  overrides: Partial<PrometheusRuleGroupLimitDeclaration> = {},
): PrometheusRuleGroupLimitDeclaration => ({
  source: 'production',
  file: 'rules/api.yml',
  group: 'api',
  limit: { status: 'finite', value: 10 },
  location: { line: 3 },
  rules: [
    { kind: 'alert', name: 'HighLatency', line: 8 },
    { kind: 'recording', name: 'api:requests:rate5m', line: 14 },
  ],
  ...overrides,
});
const complete = (groups: readonly PrometheusRuleGroupLimitDeclaration[]) => ({
  status: 'complete' as const,
  groups,
});
const compare = (
  base: readonly PrometheusRuleGroupLimitDeclaration[],
  head: readonly PrometheusRuleGroupLimitDeclaration[],
) => comparePrometheusGroupRuleLimits({ base: complete(base), head: complete(head) });

describe('Prometheus group rule limits', () => {
  it('reports newly finite limits from confirmed unlimited groups, including zero', () => {
    const result = compare(
      [group({ limit: { status: 'unlimited' } })],
      [group({ limit: { status: 'finite', value: 0 } })],
    );
    expect(result).toMatchObject({
      status: 'compared',
      changes: [
        {
          change: 'newly_finite',
          previousLimit: { status: 'unlimited' },
          currentLimit: { status: 'finite', value: 0 },
          affectedRules: [
            { kind: 'alert', name: 'HighLatency' },
            { kind: 'recording', name: 'api:requests:rate5m' },
          ],
        },
      ],
    });
  });

  it('reports lowered finite limits but ignores equal or larger limits', () => {
    const base = [group()];
    expect(compare(base, [group({ limit: { status: 'finite', value: 9 } })]).changes).toHaveLength(
      1,
    );
    expect(compare(base, [group({ limit: { status: 'finite', value: 10 } })]).changes).toHaveLength(
      0,
    );
    expect(compare(base, [group({ limit: { status: 'finite', value: 11 } })]).changes).toHaveLength(
      0,
    );
  });

  it('keeps same-name groups in different files distinct', () => {
    const result = compare(
      [
        group({ file: 'rules/a.yml', limit: { status: 'unlimited' } }),
        group({ file: 'rules/b.yml', limit: { status: 'finite', value: 12 } }),
      ],
      [
        group({ file: 'rules/a.yml', limit: { status: 'finite', value: 4 } }),
        group({ file: 'rules/b.yml', limit: { status: 'finite', value: 12 } }),
      ],
    );
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]?.file).toBe('rules/a.yml');
  });

  it('does not treat unknown or unresolved observations as confirmed unlimited', () => {
    for (const status of ['unknown', 'unresolved'] as const) {
      const result = compare(
        [group({ limit: { status } })],
        [group({ limit: { status: 'finite', value: 1 } })],
      );
      expect(result).toMatchObject({
        status: 'uncertain',
        reason: 'unknown_limit',
        groups: [{ side: 'base', source: 'production', file: 'rules/api.yml', group: 'api' }],
        changes: [],
      });
    }
  });

  it('reports incomplete and ambiguous group observations as uncertain', () => {
    expect(
      comparePrometheusGroupRuleLimits({ base: { status: 'incomplete' }, head: complete([]) }),
    ).toMatchObject({ status: 'uncertain', reason: 'incomplete_inventory' });
    const duplicate = group();
    expect(
      compare(
        [duplicate, { ...duplicate, location: { line: 30 } }],
        [group({ limit: { status: 'finite', value: 2 } })],
      ),
    ).toMatchObject({ status: 'uncertain', reason: 'ambiguous_group' });
  });

  it('returns deterministic results when observations and rules are reordered', () => {
    const base = [
      group({ file: 'rules/b.yml', group: 'z', rules: [{ kind: 'alert', name: 'Zed', line: 10 }] }),
      group({
        file: 'rules/a.yml',
        group: 'a',
        rules: [{ kind: 'recording', name: 'Alpha', line: 5 }],
      }),
    ];
    const head = [
      group({
        file: 'rules/b.yml',
        group: 'z',
        limit: { status: 'finite', value: 1 },
        rules: [{ kind: 'alert', name: 'Zed', line: 10 }],
      }),
      group({
        file: 'rules/a.yml',
        group: 'a',
        limit: { status: 'finite', value: 3 },
        rules: [{ kind: 'recording', name: 'Alpha', line: 5 }],
      }),
    ];
    expect(compare(base, head)).toEqual(compare([...base].reverse(), [...head].reverse()));
  });

  it('includes the static tool attribution', () => {
    expect(compare([group()], [group()])).toMatchObject({
      validatorVersion: PROMETHEUS_GROUP_RULE_LIMITS_VERSION,
      evidenceCeiling: 'static_tool',
    });
  });
});
