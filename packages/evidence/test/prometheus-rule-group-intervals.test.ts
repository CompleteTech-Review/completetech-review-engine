import { describe, expect, it } from 'vitest';
import {
  PROMETHEUS_RULE_GROUP_INTERVALS_VERSION,
  comparePrometheusRuleGroupIntervals,
  type PrometheusRuleGroup,
  type PrometheusRuleGroupSnapshot,
} from '../src/prometheus-rule-group-intervals.js';

const group = (overrides: Partial<PrometheusRuleGroup> = {}): PrometheusRuleGroup => ({
  file: 'rules/api.yml',
  name: 'api-alerts',
  interval: '30s',
  rules: [{ kind: 'alert', name: 'HighLatency' }],
  ...overrides,
});

const inheritedGroup = (
  overrides: Omit<Partial<PrometheusRuleGroup>, 'interval'> = {},
): PrometheusRuleGroup => ({
  file: 'rules/api.yml',
  name: 'api-alerts',
  rules: [{ kind: 'alert', name: 'HighLatency' }],
  ...overrides,
});

const complete = (
  groups: readonly PrometheusRuleGroup[],
  defaultInterval?: string,
): PrometheusRuleGroupSnapshot => ({
  status: 'complete',
  ...(defaultInterval !== undefined ? { defaultInterval } : {}),
  groups,
});

describe('offline Prometheus rule group interval comparison', () => {
  it('flags increased evaluation interval for retained alert and recording rules only', () => {
    const base = complete([
      group({
        interval: '30s',
        rules: [
          { kind: 'alert', name: 'HighLatency' },
          { kind: 'alert', name: 'RemovedAlert' },
          { kind: 'recording', name: 'request_rate:5m' },
        ],
      }),
    ]);
    const head = complete([
      group({
        interval: '2m',
        rules: [
          { kind: 'recording', name: 'request_rate:5m' },
          { kind: 'alert', name: 'HighLatency' },
          { kind: 'alert', name: 'AddedAlert' },
        ],
      }),
    ]);

    const result = comparePrometheusRuleGroupIntervals({ base, head });
    expect(result).toEqual({
      validatorVersion: PROMETHEUS_RULE_GROUP_INTERVALS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'compared',
      truncated: false,
      totalIncreasedGroups: 1,
      observations: [
        {
          evidenceLevel: 'static_tool',
          kind: 'evaluation_interval_increased',
          file: 'rules/api.yml',
          group: 'api-alerts',
          previous: { raw: '30s', ms: 30_000, source: 'group' },
          current: { raw: '2m', ms: 120_000, source: 'group' },
          rules: [
            { kind: 'alert', name: 'HighLatency' },
            { kind: 'recording', name: 'request_rate:5m' },
          ],
        },
      ],
    });
  });

  it('treats equivalent durations as unchanged', () => {
    const base = complete([group({ interval: '1m' })]);
    const head = complete([group({ interval: '60s' })]);
    expect(comparePrometheusRuleGroupIntervals({ base, head })).toMatchObject({
      status: 'compared',
      observations: [],
      totalIncreasedGroups: 0,
      truncated: false,
    });

    const baseCompound = complete([group({ interval: '1m30s' })]);
    const headCompound = complete([group({ interval: '90000ms' })]);
    expect(
      comparePrometheusRuleGroupIntervals({ base: baseCompound, head: headCompound }),
    ).toMatchObject({
      status: 'compared',
      observations: [],
      totalIncreasedGroups: 0,
    });
  });

  it('flags a changed inherited interval and distinguishes default from group override', () => {
    const base = complete([inheritedGroup()], '30s');
    const head = complete([inheritedGroup()], '1m');

    expect(comparePrometheusRuleGroupIntervals({ base, head })).toMatchObject({
      status: 'compared',
      observations: [
        {
          evidenceLevel: 'static_tool',
          file: 'rules/api.yml',
          group: 'api-alerts',
          previous: { raw: '30s', ms: 30_000, source: 'default' },
          current: { raw: '1m', ms: 60_000, source: 'default' },
          rules: [{ kind: 'alert', name: 'HighLatency' }],
        },
      ],
    });

    // Transition from inherited default to explicit group override
    const headOverride = complete([group({ interval: '2m' })], '30s');
    expect(comparePrometheusRuleGroupIntervals({ base, head: headOverride })).toMatchObject({
      status: 'compared',
      observations: [
        {
          previous: { raw: '30s', ms: 30_000, source: 'default' },
          current: { raw: '2m', ms: 120_000, source: 'group' },
        },
      ],
    });

    // Group override shields from slower global default
    const baseOverride = complete([group({ interval: '15s' })], '30s');
    const headSlowerDefault = complete([group({ interval: '15s' })], '5m');
    expect(
      comparePrometheusRuleGroupIntervals({ base: baseOverride, head: headSlowerDefault }),
    ).toMatchObject({
      status: 'compared',
      observations: [],
      totalIncreasedGroups: 0,
    });
  });

  it('does not flag faster cadence', () => {
    const base = complete([group({ interval: '2m' })]);
    const head = complete([group({ interval: '30s' })]);
    expect(comparePrometheusRuleGroupIntervals({ base, head })).toMatchObject({
      status: 'compared',
      observations: [],
      totalIncreasedGroups: 0,
    });
  });

  it('does not flag a group whose interval increased when no rules are retained', () => {
    const base = complete([group({ interval: '30s', rules: [{ kind: 'alert', name: 'Old' }] })]);
    const head = complete([group({ interval: '5m', rules: [{ kind: 'alert', name: 'New' }] })]);
    expect(comparePrometheusRuleGroupIntervals({ base, head })).toMatchObject({
      status: 'compared',
      observations: [],
      totalIncreasedGroups: 0,
    });
  });

  it('keeps identical group names in different files separate', () => {
    const base = complete([
      group({ file: 'rules/api.yml', name: 'shared', interval: '30s' }),
      group({ file: 'rules/worker.yml', name: 'shared', interval: '30s' }),
    ]);
    const head = complete([
      group({ file: 'rules/api.yml', name: 'shared', interval: '30s' }),
      group({ file: 'rules/worker.yml', name: 'shared', interval: '1m' }),
    ]);

    const result = comparePrometheusRuleGroupIntervals({ base, head });
    expect(result).toMatchObject({
      status: 'compared',
      totalIncreasedGroups: 1,
      observations: [
        {
          file: 'rules/worker.yml',
          group: 'shared',
          previous: { raw: '30s', ms: 30_000, source: 'group' },
          current: { raw: '1m', ms: 60_000, source: 'group' },
        },
      ],
    });
  });

  it('returns incomplete when a group lacks an interval and no default is supplied', () => {
    const base = complete([inheritedGroup()]);
    const head = complete([group({ interval: '2m' })]);
    expect(comparePrometheusRuleGroupIntervals({ base, head })).toEqual({
      validatorVersion: PROMETHEUS_RULE_GROUP_INTERVALS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable: [],
      missingDefaults: [{ side: 'base', file: 'rules/api.yml', group: 'api-alerts' }],
      observations: [],
      truncated: false,
      totalIncreasedGroups: 0,
    });

    const headMissing = complete([
      inheritedGroup({ file: 'rules/z.yml', name: 'z' }),
      inheritedGroup({ file: 'rules/a.yml', name: 'a' }),
    ]);
    expect(
      comparePrometheusRuleGroupIntervals({
        base: complete([group({ interval: '30s' })]),
        head: headMissing,
      }),
    ).toMatchObject({
      status: 'incomplete',
      unavailable: [],
      missingDefaults: [
        { side: 'head', file: 'rules/a.yml', group: 'a' },
        { side: 'head', file: 'rules/z.yml', group: 'z' },
      ],
      observations: [],
    });
  });

  it('returns incomplete when either snapshot is omitted or failed to parse', () => {
    const valid = complete([group()]);
    expect(
      comparePrometheusRuleGroupIntervals({ base: { status: 'omitted' }, head: valid }),
    ).toMatchObject({
      status: 'incomplete',
      unavailable: ['base'],
      missingDefaults: [],
      observations: [],
    });
    expect(
      comparePrometheusRuleGroupIntervals({ base: valid, head: { status: 'parse_failed' } }),
    ).toMatchObject({
      status: 'incomplete',
      unavailable: ['head'],
      missingDefaults: [],
      observations: [],
    });
  });

  it('is deterministic under input reordering', () => {
    const g1 = group({
      file: 'rules/a.yml',
      name: 'alpha',
      interval: '30s',
      rules: [
        { kind: 'recording', name: 'rec_b' },
        { kind: 'alert', name: 'AlertA' },
      ],
    });
    const g2 = group({
      file: 'rules/b.yml',
      name: 'beta',
      interval: '15s',
      rules: [{ kind: 'alert', name: 'AlertB' }],
    });

    const first = comparePrometheusRuleGroupIntervals({
      base: complete([g1, g2]),
      head: complete([
        { ...g2, interval: '1m' },
        { ...g1, interval: '2m', rules: [...g1.rules].reverse() },
      ]),
    });
    const second = comparePrometheusRuleGroupIntervals({
      base: complete([g2, g1]),
      head: complete([
        { ...g1, interval: '2m' },
        { ...g2, interval: '1m' },
      ]),
    });

    expect(first).toEqual(second);
  });

  it('rejects duplicate group identities, duplicate rule identities, and malformed inputs', () => {
    const g = group();
    expect(() =>
      comparePrometheusRuleGroupIntervals({
        base: complete([g, g]),
        head: complete([g]),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      comparePrometheusRuleGroupIntervals({
        base: complete([
          group({
            rules: [
              { kind: 'alert', name: 'Dup' },
              { kind: 'alert', name: 'Dup' },
            ],
          }),
        ]),
        head: complete([g]),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      comparePrometheusRuleGroupIntervals({
        base: complete([group({ interval: '0s' })]),
        head: complete([g]),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      comparePrometheusRuleGroupIntervals({
        base: complete([group({ file: '../secret.yml' })]),
        head: complete([g]),
      }),
    ).toThrow('invalid normalized input');
  });

  it('bounds returned observations while reporting the full count', () => {
    const baseGroups = Array.from({ length: 505 }, (_, i) =>
      group({ file: `rules/g-${String(i).padStart(4, '0')}.yml`, name: 'grp', interval: '30s' }),
    );
    const headGroups = baseGroups.map((item) => ({ ...item, interval: '1m' }));

    const result = comparePrometheusRuleGroupIntervals({
      base: complete(baseGroups),
      head: complete(headGroups),
    });

    expect(result).toMatchObject({
      status: 'compared',
      truncated: true,
      totalIncreasedGroups: 505,
    });
    expect(result.observations).toHaveLength(500);
  });
});
