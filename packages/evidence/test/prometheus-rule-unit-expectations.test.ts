import { describe, expect, it } from 'vitest';
import { comparePrometheusRuleUnitExpectations } from '../src/prometheus-rule-unit-expectations.js';

const inventory = {
  status: 'complete' as const,
  revision: 'r1',
  rules: [
    { file: 'rules/api.yml', group: 'api', alert: 'HighLatency' },
    { kind: 'recording', file: 'rules/api.yml', group: 'api', alert: 'HighLatency' },
    { file: 'rules/worker.yml', group: 'worker', alert: 'QueueFull' },
    { file: 'rules/api.yml', group: 'api', alert: 'api:http_requests:rate5m' },
  ],
};
const suites = [
  {
    file: 'tests/alerts.yml',
    ruleFiles: ['rules/api.yml', 'rules/api.yml', 'rules/worker.yml'],
    groups: [
      {
        name: 'api cases',
        tests: [
          { evalTime: '1m', alert: 'HighLatency', expectedAlerts: ['HighLatency'] },
          { evalTime: '2m', alert: 'HighLatency', expectedAlerts: [] },
          { evalTime: '3m', alert: 'RenamedLatency', expectedAlerts: ['RenamedLatency'] },
          {
            evalTime: '4m',
            alert: 'api:http_requests:rate5m',
            expectedAlerts: ['api:http_requests:rate5m'],
          },
        ],
      },
    ],
  },
];
const compare = (patch: object = {}) =>
  comparePrometheusRuleUnitExpectations({ inventory, suites, ...patch } as never);

describe('prometheus rule unit expectations', () => {
  it('keeps each test reference including empty negative expectations and evaluation time', () => {
    const result = compare();
    expect(result.status).toBe('compared');
    expect(result.diagnostics.map(({ code, group, evalTime }) => [code, group, evalTime])).toEqual([
      ['stale-alert-test', 'api cases', '3m'],
    ]);
    expect(result.references.map(({ evalTime }) => evalTime)).toEqual(['1m', '2m', '3m', '4m']);
    expect(result.references[1]).toMatchObject({ expectedAlerts: [], status: 'matched' });
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(JSON.stringify(result)).not.toMatch(/passed|executed|promtool ran/i);
  });

  it('reports ambiguous names when scoped rule files do not identify one alert', () => {
    const result = compare({
      inventory: {
        ...inventory,
        rules: [
          { file: 'rules/a.yml', group: 'a', alert: 'SharedAlert' },
          { file: 'rules/b.yml', group: 'b', alert: 'SharedAlert' },
        ],
      },
      suites: [
        {
          file: 'tests/shared.yml',
          ruleFiles: ['rules/a.yml', 'rules/b.yml'],
          groups: [
            { name: 'both', tests: [{ evalTime: '5m', alert: 'SharedAlert', expectedAlerts: [] }] },
          ],
        },
      ],
    });
    expect(result.diagnostics).toMatchObject([
      { code: 'ambiguous-alert-test', suite: 'tests/shared.yml', group: 'both', evalTime: '5m' },
    ]);
  });

  it('does not call an absent rule stale when the inventory is incomplete', () => {
    const result = compare({ inventory: { ...inventory, status: 'incomplete' } });
    expect(result.status).toBe('incomplete');
    expect(result.diagnostics).toEqual([]);
    expect(result.references.find(({ alert }) => alert === 'RenamedLatency')).toMatchObject({
      status: 'unverified',
    });
  });

  it('rejects malformed, duplicate reference identities and oversized inputs', () => {
    expect(() => compare({ suites: [suites[0], suites[0]] })).toThrow();
    expect(() =>
      compare({
        suites: [
          {
            ...suites[0],
            groups: [{ name: 'x', tests: [{ evalTime: '', alert: 'x', expectedAlerts: [] }] }],
          },
        ],
      }),
    ).toThrow();
    expect(() =>
      compare({ inventory: { ...inventory, rules: Array(10_001).fill(inventory.rules[0]) } }),
    ).toThrow();
  });
});
