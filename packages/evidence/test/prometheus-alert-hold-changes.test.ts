import { describe, expect, it } from 'vitest';
import {
  PROMETHEUS_ALERT_HOLD_CHANGES_VERSION,
  comparePrometheusAlertHoldChanges,
  type PrometheusAlertHoldRule,
} from '../src/prometheus-alert-hold-changes.js';

const rule = (overrides: Partial<PrometheusAlertHoldRule> = {}): PrometheusAlertHoldRule => ({
  ruleset: 'production',
  file: 'rules/api.yml',
  group: 'api',
  name: 'HighLatency',
  line: 12,
  holdDurationMs: 60_000,
  ...overrides,
});

const complete = (rules: readonly PrometheusAlertHoldRule[]) => ({
  status: 'complete' as const,
  rules,
});

const compare = (
  base: readonly PrometheusAlertHoldRule[],
  head: readonly PrometheusAlertHoldRule[],
) => comparePrometheusAlertHoldChanges({ base: complete(base), head: complete(head) });

describe('offline Prometheus alert hold duration comparison', () => {
  it('reports introduced, increased, and decreased waits with exact normalized durations', () => {
    const base = [
      rule({ name: 'IntroducedWait', line: 10, holdDurationMs: 0 }),
      rule({ name: 'LongerWait', line: 20, holdDurationMs: 60_000 }),
      rule({ name: 'ShorterWait', line: 30, holdDurationMs: 300_000 }),
      rule({ name: 'RemovedWait', line: 40, holdDurationMs: 120_000 }),
      rule({ name: 'UnchangedWait', line: 50, holdDurationMs: 60_000 }),
      rule({ name: 'UnchangedZero', line: 60, holdDurationMs: 0 }),
    ];
    const head = [
      rule({ name: 'IntroducedWait', line: 10, holdDurationMs: 120_000 }),
      rule({ name: 'LongerWait', line: 20, holdDurationMs: 180_000 }),
      rule({ name: 'ShorterWait', line: 30, holdDurationMs: 60_000 }),
      rule({ name: 'RemovedWait', line: 40, holdDurationMs: 0 }),
      rule({ name: 'UnchangedWait', line: 50, holdDurationMs: 60_000 }),
      rule({ name: 'UnchangedZero', line: 60, holdDurationMs: 0 }),
    ];

    expect(compare(base, head)).toEqual({
      validatorVersion: PROMETHEUS_ALERT_HOLD_CHANGES_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'compared',
      changes: [
        {
          ruleset: 'production',
          file: 'rules/api.yml',
          group: 'api',
          alert: 'IntroducedWait',
          kind: 'introduced',
          beforeMs: 0,
          afterMs: 120_000,
        },
        {
          ruleset: 'production',
          file: 'rules/api.yml',
          group: 'api',
          alert: 'LongerWait',
          kind: 'increased',
          beforeMs: 60_000,
          afterMs: 180_000,
        },
        {
          ruleset: 'production',
          file: 'rules/api.yml',
          group: 'api',
          alert: 'RemovedWait',
          kind: 'decreased',
          beforeMs: 120_000,
          afterMs: 0,
        },
        {
          ruleset: 'production',
          file: 'rules/api.yml',
          group: 'api',
          alert: 'ShorterWait',
          kind: 'decreased',
          beforeMs: 300_000,
          afterMs: 60_000,
        },
      ],
      unknown: [],
    });
  });

  it('treats equivalent caller-normalized durations as unchanged (e.g. 1m = 60s = 60000ms)', () => {
    const oneMinuteMs = 60 * 1000;
    const sixtySecondsMs = 60_000;
    const base = [rule({ holdDurationMs: oneMinuteMs, line: 10 })];
    const head = [rule({ holdDurationMs: sixtySecondsMs, line: 42 })];
    expect(compare(base, head)).toEqual({
      validatorVersion: PROMETHEUS_ALERT_HOLD_CHANGES_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'compared',
      changes: [],
      unknown: [],
    });
  });

  it('separates unknown effective durations from zero instead of treating unknown as zero', () => {
    const base = [
      rule({ name: 'BaseUnknown', holdDurationMs: null }),
      rule({ name: 'HeadUnknown', holdDurationMs: 0 }),
      rule({ name: 'BothUnknown', holdDurationMs: null }),
      rule({ name: 'KnownZero', holdDurationMs: 0 }),
    ];
    const head = [
      rule({ name: 'BaseUnknown', holdDurationMs: 0 }),
      rule({ name: 'HeadUnknown', holdDurationMs: null }),
      rule({ name: 'BothUnknown', holdDurationMs: null }),
      rule({ name: 'KnownZero', holdDurationMs: 0 }),
    ];

    expect(compare(base, head)).toEqual({
      validatorVersion: PROMETHEUS_ALERT_HOLD_CHANGES_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'compared',
      changes: [],
      unknown: [
        {
          ruleset: 'production',
          file: 'rules/api.yml',
          group: 'api',
          alert: 'BaseUnknown',
          reason: 'base-unknown',
          beforeMs: null,
          afterMs: 0,
        },
        {
          ruleset: 'production',
          file: 'rules/api.yml',
          group: 'api',
          alert: 'BothUnknown',
          reason: 'both-unknown',
          beforeMs: null,
          afterMs: null,
        },
        {
          ruleset: 'production',
          file: 'rules/api.yml',
          group: 'api',
          alert: 'HeadUnknown',
          reason: 'head-unknown',
          beforeMs: 0,
          afterMs: null,
        },
      ],
    });
  });

  it('does not match alerts that move groups or share names across files or groups', () => {
    const base = [
      rule({ file: 'rules/a.yml', group: 'api', name: 'HighLatency', holdDurationMs: 60_000 }),
      rule({ file: 'rules/b.yml', group: 'api', name: 'HighLatency', holdDurationMs: 30_000 }),
      rule({ file: 'rules/a.yml', group: 'worker', name: 'HighLatency', holdDurationMs: 90_000 }),
    ];
    const head = [
      // Moved from group 'api' to 'api-v2' in the same file: not matched as a hold change
      rule({ file: 'rules/a.yml', group: 'api-v2', name: 'HighLatency', holdDurationMs: 300_000 }),
      // Same alert name in rules/b.yml group 'api' increased
      rule({ file: 'rules/b.yml', group: 'api', name: 'HighLatency', holdDurationMs: 120_000 }),
      // Same alert name in rules/a.yml group 'worker' unchanged
      rule({ file: 'rules/a.yml', group: 'worker', name: 'HighLatency', holdDurationMs: 90_000 }),
    ];

    expect(compare(base, head)).toEqual({
      validatorVersion: PROMETHEUS_ALERT_HOLD_CHANGES_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'compared',
      changes: [
        {
          ruleset: 'production',
          file: 'rules/b.yml',
          group: 'api',
          alert: 'HighLatency',
          kind: 'increased',
          beforeMs: 30_000,
          afterMs: 120_000,
        },
      ],
      unknown: [],
    });
  });

  it('ignores lost and newly added rules because they are outside hold-duration comparison', () => {
    const base = [rule({ name: 'DeletedAlert', holdDurationMs: 60_000 })];
    const head = [rule({ name: 'AddedAlert', holdDurationMs: 120_000 })];
    expect(compare(base, head)).toEqual({
      validatorVersion: PROMETHEUS_ALERT_HOLD_CHANGES_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'compared',
      changes: [],
      unknown: [],
    });
  });

  it('returns incomplete when either inventory is omitted, partial, or parse_failed', () => {
    for (const status of ['omitted', 'partial', 'parse_failed'] as const) {
      expect(comparePrometheusAlertHoldChanges({ base: { status }, head: complete([]) })).toEqual({
        validatorVersion: PROMETHEUS_ALERT_HOLD_CHANGES_VERSION,
        evidenceCeiling: 'static_tool',
        status: 'incomplete',
        unavailable: ['base'],
        changes: [],
        unknown: [],
      });
      expect(
        comparePrometheusAlertHoldChanges({ base: complete([rule()]), head: { status } }),
      ).toEqual({
        validatorVersion: PROMETHEUS_ALERT_HOLD_CHANGES_VERSION,
        evidenceCeiling: 'static_tool',
        status: 'incomplete',
        unavailable: ['head'],
        changes: [],
        unknown: [],
      });
    }
    expect(
      comparePrometheusAlertHoldChanges({
        base: { status: 'partial' },
        head: { status: 'parse_failed' },
      }),
    ).toEqual({
      validatorVersion: PROMETHEUS_ALERT_HOLD_CHANGES_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable: ['base', 'head'],
      changes: [],
      unknown: [],
    });
  });

  it('is deterministic under input reordering', () => {
    const b1 = rule({ file: 'rules/b.yml', group: 'worker', name: 'B', holdDurationMs: 10_000 });
    const b2 = rule({ file: 'rules/a.yml', group: 'api', name: 'A', holdDurationMs: 0 });
    const h1 = rule({ file: 'rules/b.yml', group: 'worker', name: 'B', holdDurationMs: 20_000 });
    const h2 = rule({ file: 'rules/a.yml', group: 'api', name: 'A', holdDurationMs: 5_000 });

    expect(compare([b1, b2], [h1, h2])).toEqual(compare([b2, b1], [h2, h1]));
  });

  it('rejects duplicate alert identities within an inventory', () => {
    const a = rule({ line: 10, holdDurationMs: 60_000 });
    const dup = rule({ line: 20, holdDurationMs: 120_000 });
    expect(() => compare([a, dup], [])).toThrow('invalid normalized input');
    expect(() => compare([], [a, a])).toThrow('invalid normalized input');
  });

  it('rejects malformed or missing explicit hold durations', () => {
    const malformed: readonly unknown[] = [
      undefined,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      '60s',
      '1m',
      true,
      {},
      Number.MAX_SAFE_INTEGER + 1,
    ];
    for (const value of malformed) {
      const candidate = { ...rule(), holdDurationMs: value } as unknown as PrometheusAlertHoldRule;
      expect(() => compare([candidate], [])).toThrow('invalid normalized input');
    }

    const missing = {
      ruleset: 'production',
      file: 'rules/api.yml',
      group: 'api',
      name: 'HighLatency',
      line: 12,
    } as unknown as PrometheusAlertHoldRule;
    expect(() => compare([missing], [])).toThrow('invalid normalized input');
  });

  it('rejects unsafe paths, invalid identifiers, invalid line numbers, and oversized inventories', () => {
    expect(() => compare([rule({ file: '../secret.yml' })], [])).toThrow(
      'invalid normalized input',
    );
    expect(() => compare([rule({ file: '/etc/prometheus/rules.yml' })], [])).toThrow(
      'invalid normalized input',
    );
    expect(() => compare([rule({ group: '../bad' })], [])).toThrow('invalid normalized input');
    expect(() => compare([rule({ line: 0 })], [])).toThrow('invalid normalized input');

    const tooMany = Array.from({ length: 10_001 }, (_, i) =>
      rule({ name: `Alert_${i}`, line: i + 1 }),
    );
    expect(() => compare(tooMany, [])).toThrow('invalid normalized input');
  });
});
