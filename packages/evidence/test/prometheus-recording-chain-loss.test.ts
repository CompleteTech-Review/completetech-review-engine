import { describe, expect, it } from 'vitest';
import { comparePrometheusRecordingChainLoss } from '../src/prometheus-recording-chain-loss.js';

type Identity = { ruleset: string; group: string; kind: 'alert' | 'recording'; name: string };
type Dependency =
  { kind: 'local'; series: string; target: Identity } | { kind: 'external'; series: string };
type Rule = Identity & { file: string; line: number; dependencies: Dependency[] };
const recording = (
  name: string,
  dependencies: Dependency[] = [],
  extra: Partial<Rule> = {},
): Rule => ({
  ruleset: 'prod',
  group: 'api',
  kind: 'recording',
  name,
  file: `rules/${name}.yml`,
  line: 1,
  dependencies,
  ...extra,
});
const alert = (dependencies: Dependency[] = [], extra: Partial<Rule> = {}): Rule => ({
  ruleset: 'prod',
  group: 'api',
  kind: 'alert',
  name: 'HighLatency',
  file: 'rules/alerts.yml',
  line: 4,
  dependencies,
  ...extra,
});
const local = (
  name: string,
  target: Identity = { ruleset: 'prod', group: 'api', kind: 'recording', name },
) => ({ kind: 'local' as const, series: name, target });
const external = (series: string) => ({ kind: 'external' as const, series });
const complete = (rules: readonly Rule[]) => ({ status: 'complete' as const, rules });
const compare = (base: readonly Rule[], head: readonly Rule[]) =>
  comparePrometheusRecordingChainLoss({ base: complete(base), head: complete(head) });

describe('Prometheus recording dependency chain loss', () => {
  it('traces shared intermediate records and attributes the shortest path to the removed output', () => {
    const a = recording('a', [local('gone')]);
    const b = recording('b', [local('gone')]);
    const alertRule = alert([local('a'), local('b')]);
    const result = compare([alertRule, a, b, recording('gone')], [alertRule, a, b]);
    expect(result).toMatchObject({
      status: 'compared',
      affected: [{ alert: 'HighLatency', missingSeries: 'gone', chain: [{ name: 'a' }] }],
    });
  });

  it('chooses a stable shortest route through a diamond and handles cycles', () => {
    const start = recording('start', [local('z'), local('a')]);
    const a = recording('a', [local('gone')]);
    const z = recording('z', [local('gone')]);
    const alertRule = alert([local('start')]);
    const base = [alertRule, start, z, a, recording('gone')];
    const result = compare(base, [alertRule, start, z, a]);
    expect(result).toMatchObject({
      affected: [{ chain: [{ name: 'start' }, { name: 'a' }], missingSeries: 'gone' }],
    });
    const cycleA = recording('cycleA', [local('cycleB')]);
    const cycleB = recording('cycleB', [local('cycleA')]);
    expect(
      compare(
        [alert([local('cycleA')]), cycleA, cycleB],
        [alert([local('cycleA')]), cycleA, cycleB],
      ),
    ).toMatchObject({ affected: [] });
  });

  it('does not treat external series as local, nor alerts that stopped using the chain as affected', () => {
    const oldAlert = alert([local('gone')]);
    expect(compare([oldAlert, recording('gone')], [alert([external('gone')])])).toMatchObject({
      affected: [],
    });
    expect(compare([oldAlert, recording('gone')], [alert([])])).toMatchObject({ affected: [] });
  });

  it('accepts a replacement producer when the caller resolves the current edge to it', () => {
    const oldTarget: Identity = {
      ruleset: 'prod',
      group: 'old-api',
      kind: 'recording',
      name: 'metric',
    };
    const replacement: Identity = {
      ruleset: 'prod',
      group: 'new-api',
      kind: 'recording',
      name: 'metric',
    };
    const before = alert([local('metric', oldTarget)]);
    const after = alert([local('metric', replacement)]);
    expect(
      compare(
        [before, recording('metric', [], { group: 'old-api' })],
        [after, recording('metric', [], { group: 'new-api' })],
      ),
    ).toMatchObject({
      affected: [],
    });
  });

  it('reports same-identity ambiguity and makes output invariant to inventory order', () => {
    const a = recording('a', [local('gone')]);
    const rule = alert([local('a')]);
    const duplicate = recording('a', [], { file: 'other/a.yml', line: 2 });
    const ambiguous = compare([rule, a, recording('gone')], [rule, a, duplicate]);
    expect(ambiguous).toMatchObject({ ambiguous: [{ alert: 'HighLatency', series: 'a' }] });
    expect(compare([rule, a, recording('gone')], [rule, a])).toEqual(
      compare([recording('gone'), a, rule], [a, rule]),
    );
  });

  it('returns incomplete for unavailable inventories and rejects malformed or over-limit inputs', () => {
    expect(
      comparePrometheusRecordingChainLoss({ base: { status: 'omitted' }, head: complete([]) }),
    ).toMatchObject({ status: 'incomplete', unavailable: ['base'], affected: [] });
    expect(() =>
      compare(
        [
          alert([
            {
              kind: 'local',
              series: 'bad name',
              target: { ruleset: 'prod', group: 'api', kind: 'recording', name: 'x' },
            },
          ]),
          recording('x'),
        ],
        [],
      ),
    ).toThrow('invalid normalized input');
    expect(() => compare([recording('a', [local('a')])], [])).not.toThrow();
    expect(() =>
      compare(
        Array.from({ length: 10_001 }, (_, i) => recording(`r${i}`)),
        [],
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare(
        [
          recording(
            'r',
            Array.from({ length: 50_000 }, (_, i) => external(`x${i}`)),
          ),
        ],
        [],
      ),
    ).not.toThrow();
    expect(() =>
      compare(
        [
          recording(
            'r',
            Array.from({ length: 50_001 }, (_, i) => external(`x${i}`)),
          ),
        ],
        [],
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare(
        [
          recording('r', [
            local('different', {
              ruleset: 'prod',
              group: 'api',
              kind: 'recording',
              name: 'target',
            }),
          ]),
        ],
        [],
      ),
    ).toThrow('invalid normalized input');
  });
});
