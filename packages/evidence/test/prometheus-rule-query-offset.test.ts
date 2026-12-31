import { describe, expect, it } from 'vitest';
import {
  PROMETHEUS_RULE_QUERY_OFFSET_VERSION,
  comparePrometheusRuleQueryOffsets,
  type PrometheusRuleDurationObservation,
  type PrometheusRuleQueryOffsetGroupDeclaration,
  type PrometheusRuleQueryOffsetInventory,
} from '../src/prometheus-rule-query-offset.js';

const fixed = (duration: string): PrometheusRuleDurationObservation => ({
  status: 'fixed',
  duration,
});
const omitted: PrometheusRuleDurationObservation = { status: 'omitted' };
const unknown: PrometheusRuleDurationObservation = { status: 'unknown' };

const group = (
  overrides: Partial<PrometheusRuleQueryOffsetGroupDeclaration> = {},
): PrometheusRuleQueryOffsetGroupDeclaration => ({
  ruleset: 'production',
  group: 'api',
  file: 'rules/api.yml',
  line: 4,
  queryOffset: fixed('2m'),
  ...overrides,
});

const complete = (
  groups: readonly PrometheusRuleQueryOffsetGroupDeclaration[],
  globalDefaultOffset?:
    { readonly status: 'fixed'; readonly duration: string } | { readonly status: 'unknown' },
): PrometheusRuleQueryOffsetInventory => ({
  status: 'complete',
  groups,
  ...(globalDefaultOffset !== undefined ? { globalDefaultOffset } : {}),
});

const compare = (
  base: readonly PrometheusRuleQueryOffsetGroupDeclaration[],
  head: readonly PrometheusRuleQueryOffsetGroupDeclaration[],
  defaults: {
    readonly base?:
      { readonly status: 'fixed'; readonly duration: string } | { readonly status: 'unknown' };
    readonly head?:
      { readonly status: 'fixed'; readonly duration: string } | { readonly status: 'unknown' };
  } = {},
) =>
  comparePrometheusRuleQueryOffsets({
    base: complete(base, defaults.base),
    head: complete(head, defaults.head),
  });

describe('offline Prometheus rule group query_offset comparison', () => {
  it('reports shifts in either direction with before/after ms, delta, and source locations', () => {
    const result = compare(
      [
        group({ group: 'api', queryOffset: fixed('2m'), file: 'rules/api.yml', line: 5 }),
        group({ group: 'worker', queryOffset: fixed('5m'), file: 'rules/worker.yml', line: 9 }),
      ],
      [
        group({ group: 'api', queryOffset: fixed('3m30s'), file: 'moved/api.yml', line: 12 }),
        group({ group: 'worker', queryOffset: fixed('1m'), file: 'moved/worker.yml', line: 18 }),
      ],
    );

    expect(result).toEqual({
      validatorVersion: PROMETHEUS_RULE_QUERY_OFFSET_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'compared',
      changes: [
        {
          ruleset: 'production',
          group: 'api',
          kind: 'increased',
          previousOffsetMs: 120_000,
          currentOffsetMs: 210_000,
          deltaMs: 90_000,
          previousLocations: [{ file: 'rules/api.yml', line: 5 }],
          currentLocations: [{ file: 'moved/api.yml', line: 12 }],
          policyDecision: 'not_evaluated',
        },
        {
          ruleset: 'production',
          group: 'worker',
          kind: 'decreased',
          previousOffsetMs: 300_000,
          currentOffsetMs: 60_000,
          deltaMs: -240_000,
          previousLocations: [{ file: 'rules/worker.yml', line: 9 }],
          currentLocations: [{ file: 'moved/worker.yml', line: 18 }],
          policyDecision: 'not_evaluated',
        },
      ],
      unresolved: [],
    });
  });

  it('treats equivalent composite units and zero representations as unchanged', () => {
    const result = compare(
      [
        group({ group: 'minutes', queryOffset: fixed('1m30s') }),
        group({ group: 'hours', queryOffset: fixed('1h') }),
        group({ group: 'days', queryOffset: fixed('1d') }),
        group({ group: 'weeks', queryOffset: fixed('1w') }),
        group({ group: 'years', queryOffset: fixed('1y') }),
        group({ group: 'composite', queryOffset: fixed('1h2m3s4ms') }),
        group({ group: 'zero', queryOffset: fixed('0') }),
        group({ group: 'zero-compound', queryOffset: fixed('0m0s') }),
      ],
      [
        group({ group: 'minutes', queryOffset: fixed('90s') }),
        group({ group: 'hours', queryOffset: fixed('60m') }),
        group({ group: 'days', queryOffset: fixed('24h') }),
        group({ group: 'weeks', queryOffset: fixed('7d') }),
        group({ group: 'years', queryOffset: fixed('365d') }),
        group({ group: 'composite', queryOffset: fixed('3723004ms') }),
        group({ group: 'zero', queryOffset: fixed('0ms') }),
        group({ group: 'zero-compound', queryOffset: fixed('0') }),
      ],
    );

    expect(result.status).toBe('compared');
    expect(result.changes).toEqual([]);
    expect(result.unresolved).toEqual([]);
  });

  it('ignores evaluation interval changes when query_offset is unchanged', () => {
    const result = compare(
      [group({ queryOffset: fixed('2m'), interval: fixed('30s') })],
      [group({ queryOffset: fixed('120s'), interval: fixed('5m') })],
    );

    expect(result.changes).toEqual([]);
    expect(result.unresolved).toEqual([]);
  });

  it('reports zero-to-nonzero and nonzero-to-zero shifts accurately', () => {
    const result = compare(
      [
        group({ group: 'enabled', queryOffset: fixed('0') }),
        group({ group: 'disabled', queryOffset: fixed('90s') }),
      ],
      [
        group({ group: 'enabled', queryOffset: fixed('90s') }),
        group({ group: 'disabled', queryOffset: fixed('0ms') }),
      ],
    );

    expect(result.changes).toEqual([
      {
        ruleset: 'production',
        group: 'disabled',
        kind: 'decreased',
        previousOffsetMs: 90_000,
        currentOffsetMs: 0,
        deltaMs: -90_000,
        previousLocations: [{ file: 'rules/api.yml', line: 4 }],
        currentLocations: [{ file: 'rules/api.yml', line: 4 }],
        policyDecision: 'not_evaluated',
      },
      {
        ruleset: 'production',
        group: 'enabled',
        kind: 'increased',
        previousOffsetMs: 0,
        currentOffsetMs: 90_000,
        deltaMs: 90_000,
        previousLocations: [{ file: 'rules/api.yml', line: 4 }],
        currentLocations: [{ file: 'rules/api.yml', line: 4 }],
        policyDecision: 'not_evaluated',
      },
    ]);
  });

  it('treats omitted values with unknown global defaults as unresolved unless an effective value is supplied', () => {
    const unresolvedResult = compare(
      [group({ group: 'from-base', queryOffset: omitted })],
      [group({ group: 'from-base', queryOffset: fixed('2m') })],
    );
    expect(unresolvedResult.changes).toEqual([]);
    expect(unresolvedResult.unresolved).toEqual([
      {
        ruleset: 'production',
        group: 'from-base',
        reason: 'omitted-with-unknown-default',
        previousLocations: [{ file: 'rules/api.yml', line: 4 }],
        currentLocations: [{ file: 'rules/api.yml', line: 4 }],
      },
    ]);

    const explicitUnknownDefault = compare(
      [group({ group: 'from-head', queryOffset: fixed('2m') })],
      [group({ group: 'from-head', queryOffset: omitted })],
      { head: { status: 'unknown' } },
    );
    expect(explicitUnknownDefault.changes).toEqual([]);
    expect(explicitUnknownDefault.unresolved).toEqual([
      {
        ruleset: 'production',
        group: 'from-head',
        reason: 'omitted-with-unknown-default',
        previousLocations: [{ file: 'rules/api.yml', line: 4 }],
        currentLocations: [{ file: 'rules/api.yml', line: 4 }],
      },
    ]);

    const withGroupEffective = compare(
      [
        group({
          group: 'effective-group',
          queryOffset: omitted,
          effectiveQueryOffset: fixed('1m'),
        }),
      ],
      [group({ group: 'effective-group', queryOffset: fixed('3m') })],
    );
    expect(withGroupEffective.unresolved).toEqual([]);
    expect(withGroupEffective.changes).toEqual([
      {
        ruleset: 'production',
        group: 'effective-group',
        kind: 'increased',
        previousOffsetMs: 60_000,
        currentOffsetMs: 180_000,
        deltaMs: 120_000,
        previousLocations: [{ file: 'rules/api.yml', line: 4 }],
        currentLocations: [{ file: 'rules/api.yml', line: 4 }],
        policyDecision: 'not_evaluated',
      },
    ]);

    const withGlobalDefault = compare(
      [group({ group: 'global-default', queryOffset: omitted })],
      [group({ group: 'global-default', queryOffset: omitted })],
      {
        base: { status: 'fixed', duration: '2m' },
        head: { status: 'fixed', duration: '30s' },
      },
    );
    expect(withGlobalDefault.unresolved).toEqual([]);
    expect(withGlobalDefault.changes).toEqual([
      {
        ruleset: 'production',
        group: 'global-default',
        kind: 'decreased',
        previousOffsetMs: 120_000,
        currentOffsetMs: 30_000,
        deltaMs: -90_000,
        previousLocations: [{ file: 'rules/api.yml', line: 4 }],
        currentLocations: [{ file: 'rules/api.yml', line: 4 }],
        policyDecision: 'not_evaluated',
      },
    ]);
  });

  it('ignores renamed groups and keeps duplicate group names across rulesets separate', () => {
    const result = compare(
      [
        group({ ruleset: 'production', group: 'old-name', queryOffset: fixed('5m') }),
        group({ ruleset: 'production', group: 'shared', queryOffset: fixed('2m') }),
        group({ ruleset: 'staging', group: 'shared', queryOffset: fixed('2m') }),
      ],
      [
        group({ ruleset: 'production', group: 'new-name', queryOffset: fixed('1m') }),
        group({ ruleset: 'production', group: 'shared', queryOffset: fixed('2m') }),
        group({ ruleset: 'staging', group: 'shared', queryOffset: fixed('4m') }),
      ],
    );

    expect(result.unresolved).toEqual([]);
    expect(result.changes).toEqual([
      {
        ruleset: 'staging',
        group: 'shared',
        kind: 'increased',
        previousOffsetMs: 120_000,
        currentOffsetMs: 240_000,
        deltaMs: 120_000,
        previousLocations: [{ file: 'rules/api.yml', line: 4 }],
        currentLocations: [{ file: 'rules/api.yml', line: 4 }],
        policyDecision: 'not_evaluated',
      },
    ]);
  });

  it('returns incomplete when either or both inventories are omitted or failed to parse', () => {
    const head = complete([group()]);
    expect(comparePrometheusRuleQueryOffsets({ base: { status: 'omitted' }, head })).toEqual({
      validatorVersion: PROMETHEUS_RULE_QUERY_OFFSET_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable: ['base'],
      changes: [],
      unresolved: [],
    });

    expect(
      comparePrometheusRuleQueryOffsets({
        base: { status: 'parse_failed' },
        head: { status: 'omitted' },
      }),
    ).toEqual({
      validatorVersion: PROMETHEUS_RULE_QUERY_OFFSET_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable: ['base', 'head'],
      changes: [],
      unresolved: [],
    });
  });

  it('distinguishes incomplete observations from omitted values and handles multiple declarations', () => {
    const { queryOffset: _ignored, ...absentField } = group({ group: 'absent-field' });
    void _ignored;

    const incomplete = compare(
      [group({ group: 'explicit-unknown', queryOffset: unknown }), absentField],
      [
        group({ group: 'explicit-unknown', queryOffset: fixed('2m') }),
        group({ group: 'absent-field', queryOffset: fixed('2m') }),
      ],
    );
    expect(incomplete.changes).toEqual([]);
    expect(incomplete.unresolved).toEqual([
      {
        ruleset: 'production',
        group: 'absent-field',
        reason: 'incomplete-observation',
        previousLocations: [{ file: 'rules/api.yml', line: 4 }],
        currentLocations: [{ file: 'rules/api.yml', line: 4 }],
      },
      {
        ruleset: 'production',
        group: 'explicit-unknown',
        reason: 'incomplete-observation',
        previousLocations: [{ file: 'rules/api.yml', line: 4 }],
        currentLocations: [{ file: 'rules/api.yml', line: 4 }],
      },
    ]);

    const agreeing = compare(
      [
        group({ file: 'rules/b.yml', line: 2, queryOffset: fixed('2m') }),
        group({ file: 'rules/a.yml', line: 1, queryOffset: fixed('120s') }),
      ],
      [group({ file: 'rules/c.yml', line: 4, queryOffset: fixed('3m') })],
    );
    expect(agreeing.unresolved).toEqual([]);
    expect(agreeing.changes[0]?.previousLocations).toEqual([
      { file: 'rules/a.yml', line: 1 },
      { file: 'rules/b.yml', line: 2 },
    ]);

    const conflicting = compare(
      [
        group({ file: 'rules/a.yml', line: 1, queryOffset: fixed('2m') }),
        group({ file: 'rules/b.yml', line: 2, queryOffset: fixed('5m') }),
      ],
      [group({ file: 'rules/c.yml', line: 4, queryOffset: fixed('3m') })],
    );
    expect(conflicting.changes).toEqual([]);
    expect(conflicting.unresolved).toEqual([
      {
        ruleset: 'production',
        group: 'api',
        reason: 'ambiguous-multiple-declarations',
        previousLocations: [
          { file: 'rules/a.yml', line: 1 },
          { file: 'rules/b.yml', line: 2 },
        ],
        currentLocations: [{ file: 'rules/c.yml', line: 4 }],
      },
    ]);
  });

  it('is deterministic under reordering and rejects overflow, invalid unit order, and malformed inputs', () => {
    const a = group({ ruleset: 'alpha', group: 'a', queryOffset: fixed('1m') });
    const b = group({ ruleset: 'beta', group: 'b', queryOffset: fixed('5m') });
    expect(
      compare(
        [a, b],
        [
          { ...a, queryOffset: fixed('2m') },
          { ...b, queryOffset: fixed('3m') },
        ],
      ),
    ).toEqual(
      compare(
        [b, a],
        [
          { ...b, queryOffset: fixed('3m') },
          { ...a, queryOffset: fixed('2m') },
        ],
      ),
    );

    for (const bad of [
      '300000000y',
      '9999999999999999ms',
      '-2m',
      '1.5m',
      '1s1m',
      '5m1h',
      '10ms1s',
      '1m1m',
      '5mo',
      '10us',
      ' 1m',
      '',
    ]) {
      expect(() =>
        compare([group({ queryOffset: fixed(bad) })], [group({ queryOffset: fixed('1m') })]),
      ).toThrow('invalid normalized input');
    }

    expect(() =>
      compare([group({ queryOffset: fixed('1m'), interval: fixed('1s1m') })], [group()]),
    ).toThrow('invalid normalized input');

    expect(() =>
      compare(
        [group({ queryOffset: omitted, effectiveQueryOffset: fixed('300000000y') })],
        [group()],
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      compare([group({ queryOffset: omitted })], [group()], {
        base: { status: 'fixed', duration: '1s1m' },
      }),
    ).toThrow('invalid normalized input');

    expect(() => compare([group({ group: '../escape' })], [group()])).toThrow(
      'invalid normalized input',
    );

    expect(() => compare([group({ file: '/abs/path.yml' })], [group()])).toThrow(
      'invalid normalized input',
    );

    expect(() => compare([group({ line: 0 })], [group()])).toThrow('invalid normalized input');
  });
});
