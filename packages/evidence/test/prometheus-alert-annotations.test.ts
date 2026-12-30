import { describe, expect, it } from 'vitest';
import { comparePrometheusAlertAnnotations } from '../src/prometheus-alert-annotations.js';

type Rule = {
  ruleset: string;
  group: string;
  alert: string;
  file: string;
  annotations: { key: string; value: string }[];
};
const rule = (overrides: Partial<Rule> = {}): Rule => ({
  ruleset: 'production',
  group: 'api',
  alert: 'HighLatency',
  file: 'rules/api.yml',
  annotations: [
    { key: 'summary', value: 'Latency is high' },
    { key: 'runbook_url', value: 'https://docs.example/runbook' },
  ],
  ...overrides,
});
const complete = (rules: readonly Rule[]) => ({ status: 'complete' as const, rules });
const compare = (base: readonly Rule[], head: readonly Rule[]) =>
  comparePrometheusAlertAnnotations({ base: complete(base), head: complete(head) });

describe('offline Prometheus alert annotation comparison', () => {
  it('reports removed and emptied populated keys without exposing values, preserving rule attribution', () => {
    const result = compare([rule()], [rule({ annotations: [{ key: 'summary', value: '   ' }] })]);
    expect(result).toMatchObject({
      status: 'compared',
      losses: [
        {
          ruleset: 'production',
          group: 'api',
          alert: 'HighLatency',
          file: 'rules/api.yml',
          key: 'runbook_url',
          reason: 'removed',
        },
        {
          ruleset: 'production',
          group: 'api',
          alert: 'HighLatency',
          file: 'rules/api.yml',
          key: 'summary',
          reason: 'emptied',
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('Latency is high');
    expect(JSON.stringify(result)).not.toContain('https://docs.example/runbook');
  });

  it('keeps changed populated text separate from losses', () => {
    expect(
      compare(
        [rule()],
        [
          rule({
            annotations: [
              { key: 'summary', value: 'Different wording' },
              { key: 'runbook_url', value: 'https://docs.example/new' },
            ],
          }),
        ],
      ),
    ).toMatchObject({
      status: 'compared',
      losses: [],
      edits: [
        {
          ruleset: 'production',
          group: 'api',
          alert: 'HighLatency',
          file: 'rules/api.yml',
          key: 'runbook_url',
        },
        {
          ruleset: 'production',
          group: 'api',
          alert: 'HighLatency',
          file: 'rules/api.yml',
          key: 'summary',
        },
      ],
    });
  });

  it('attributes same alert names by group and skips ambiguous declarations and renamed alerts', () => {
    const a = rule();
    const b = rule({ group: 'worker' });
    expect(compare([a, b], [rule({ annotations: [] }), b]).losses).toMatchObject([
      { group: 'api', alert: 'HighLatency', key: 'runbook_url' },
      { group: 'api', alert: 'HighLatency', key: 'summary' },
    ]);
    expect(compare([a], [rule({ alert: 'LatencyHigh', annotations: [] })]).losses).toEqual([]);
    expect(compare([a, rule({ file: 'rules/other.yml' })], [a]).losses).toEqual([]);
  });

  it('requires complete inventories and validates duplicate keys and bounds', () => {
    expect(
      comparePrometheusAlertAnnotations({ base: { status: 'omitted' }, head: complete([]) }),
    ).toMatchObject({
      status: 'incomplete',
      losses: [],
      edits: [],
      unavailable: ['base'],
    });
    expect(() =>
      compare(
        [
          rule({
            annotations: [
              { key: 'summary', value: 'x' },
              { key: 'summary', value: 'y' },
            ],
          }),
        ],
        [],
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare([rule({ annotations: [{ key: 'x'.repeat(257), value: 'v' }] })], []),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare(
        [rule()],
        Array.from({ length: 10_001 }, (_, i) => rule({ alert: `A${i}` })),
      ),
    ).toThrow('invalid normalized input');
  });

  it('returns deterministic observations regardless of input ordering', () => {
    const a = rule();
    const b = rule({ group: 'worker', alert: 'QueueStalled', file: 'rules/worker.yml' });
    expect(compare([a, b], [])).toEqual(compare([b, a], []));
  });
});
