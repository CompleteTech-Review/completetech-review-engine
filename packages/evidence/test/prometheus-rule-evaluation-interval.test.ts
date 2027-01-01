import { describe, expect, it } from 'vitest';
import { comparePrometheusRuleEvaluationInterval } from '../src/prometheus-rule-evaluation-interval.js';

type Rule = {
  ruleset: string;
  group: string;
  kind: 'alert' | 'recording';
  name: string;
  evaluationInterval?: string | undefined;
  file: string;
  line: number;
};

const rule = (overrides: Partial<Rule> = {}): Rule => ({
  ruleset: 'production',
  group: 'api',
  kind: 'alert',
  name: 'HighLatency',
  evaluationInterval: '30s',
  file: 'rules/api.yml',
  line: 12,
  ...overrides,
});
const complete = (rules: readonly Rule[]) => ({ status: 'complete' as const, rules });
const compare = (base: readonly Rule[], head: readonly Rule[]) =>
  comparePrometheusRuleEvaluationInterval({ base: complete(base), head: complete(head) });

describe('offline Prometheus rule evaluation interval comparison', () => {
  it('normalizes equivalent duration units and reports only a longer head interval', () => {
    expect(
      compare([rule({ evaluationInterval: '1m30s' })], [rule({ evaluationInterval: '90s' })]),
    ).toMatchObject({
      status: 'compared',
      changes: [],
    });
    expect(
      compare(
        [rule({ evaluationInterval: '30s' })],
        [rule({ evaluationInterval: '1m', file: 'new.yml', line: 7 })],
      ),
    ).toMatchObject({
      changes: [
        {
          ruleset: 'production',
          group: 'api',
          kind: 'alert',
          name: 'HighLatency',
          previousIntervalMs: 30_000,
          currentIntervalMs: 60_000,
          previousLocations: [{ file: 'rules/api.yml', line: 12 }],
          currentLocations: [{ file: 'new.yml', line: 7 }],
        },
      ],
    });
  });

  it('scopes matches to ruleset, group, kind and name, including both kinds in one group', () => {
    const base = [
      rule(),
      rule({ kind: 'recording', name: 'http_requests:rate5m' }),
      rule({ group: 'worker' }),
      rule({ ruleset: 'staging' }),
    ];
    const head = [
      rule({ evaluationInterval: '1m' }),
      rule({ kind: 'recording', name: 'http_requests:rate5m', evaluationInterval: '1m' }),
      rule({ group: 'worker' }),
      rule({ ruleset: 'staging' }),
    ];
    expect(compare(base, head).changes).toHaveLength(2);
  });

  it('does not infer an interval from absent global configuration', () => {
    expect(
      compare([rule({ evaluationInterval: undefined })], [rule({ evaluationInterval: '1m' })]),
    ).toMatchObject({
      status: 'compared',
      changes: [],
      unresolved: [{ reason: 'incomplete-observation' }],
    });
  });

  it('marks conflicting duplicate declarations ambiguous and keeps identical duplicates comparable', () => {
    expect(
      compare([rule(), rule({ file: 'copy.yml', line: 3 })], [rule({ evaluationInterval: '1m' })]),
    ).toMatchObject({ changes: [{ kind: 'alert' }], unresolved: [] });
    expect(
      compare(
        [rule(), rule({ evaluationInterval: '45s', file: 'copy.yml', line: 3 })],
        [rule({ evaluationInterval: '1m' })],
      ),
    ).toMatchObject({
      changes: [],
      unresolved: [{ reason: 'ambiguous-multiple-declarations' }],
    });
  });

  it('returns incomplete for unavailable inventories and is deterministic', () => {
    const a = rule();
    const b = rule({ kind: 'recording', name: 'metric', group: 'worker' });
    expect(compare([a, b], [])).toEqual(compare([b, a], []));
    expect(
      comparePrometheusRuleEvaluationInterval({ base: { status: 'omitted' }, head: complete([a]) }),
    ).toMatchObject({
      status: 'incomplete',
      unavailable: ['base'],
      changes: [],
      unresolved: [],
    });
  });
});
