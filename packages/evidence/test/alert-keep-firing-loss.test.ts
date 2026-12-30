import { describe, expect, it } from 'vitest';
import {
  ALERT_KEEP_FIRING_LOSS_VERSION,
  compareAlertKeepFiringLoss,
  type AlertKeepFiringObservation,
  type AlertKeepFiringRuleDeclaration,
} from '../src/alert-keep-firing-loss.js';

const fixed = (duration: string): AlertKeepFiringObservation => ({ status: 'fixed', duration });
const omitted: AlertKeepFiringObservation = { status: 'omitted' };
const unknown: AlertKeepFiringObservation = { status: 'unknown' };

const alert = (
  overrides: Partial<AlertKeepFiringRuleDeclaration> = {},
): AlertKeepFiringRuleDeclaration => ({
  ruleset: 'production',
  group: 'api',
  kind: 'alert',
  name: 'HighLatency',
  file: 'rules/api.yml',
  line: 12,
  keepFiringFor: fixed('5m'),
  ...overrides,
});

const complete = (rules: readonly AlertKeepFiringRuleDeclaration[]) => ({
  status: 'complete' as const,
  rules,
});

const compare = (
  base: readonly AlertKeepFiringRuleDeclaration[],
  head: readonly AlertKeepFiringRuleDeclaration[],
) => compareAlertKeepFiringLoss({ base: complete(base), head: complete(head) });

describe('offline Prometheus keep_firing_for comparison', () => {
  it('detects shortened and removed keep_firing_for intervals without deciding policy', () => {
    const result = compare(
      [
        alert({ name: 'Shortened', keepFiringFor: fixed('5m'), file: 'rules/a.yml', line: 10 }),
        alert({ name: 'Removed', keepFiringFor: fixed('2m'), file: 'rules/b.yml', line: 20 }),
      ],
      [
        alert({ name: 'Shortened', keepFiringFor: fixed('2m'), file: 'moved/a.yml', line: 14 }),
        alert({ name: 'Removed', keepFiringFor: omitted, file: 'moved/b.yml', line: 24 }),
      ],
    );

    expect(result).toEqual({
      validatorVersion: ALERT_KEEP_FIRING_LOSS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'compared',
      changes: [
        {
          ruleset: 'production',
          group: 'api',
          alert: 'Removed',
          kind: 'removed',
          previousDurationMs: 120_000,
          currentDurationMs: null,
          previousLocations: [{ file: 'rules/b.yml', line: 20 }],
          currentLocations: [{ file: 'moved/b.yml', line: 24 }],
          policyDecision: 'not_evaluated',
        },
        {
          ruleset: 'production',
          group: 'api',
          alert: 'Shortened',
          kind: 'shortened',
          previousDurationMs: 300_000,
          currentDurationMs: 120_000,
          previousLocations: [{ file: 'rules/a.yml', line: 10 }],
          currentLocations: [{ file: 'moved/a.yml', line: 14 }],
          policyDecision: 'not_evaluated',
        },
      ],
      unresolved: [],
    });
  });

  it('treats equivalent units, unchanged durations, and longer durations as non-regressions', () => {
    const result = compare(
      [
        alert({ name: 'EquivMinutes', keepFiringFor: fixed('1m30s') }),
        alert({ name: 'EquivHours', keepFiringFor: fixed('1h') }),
        alert({ name: 'EquivDays', keepFiringFor: fixed('1d') }),
        alert({ name: 'EquivWeeks', keepFiringFor: fixed('1w') }),
        alert({ name: 'EquivZero', keepFiringFor: fixed('0') }),
        alert({ name: 'Longer', keepFiringFor: fixed('5m') }),
        alert({ name: 'Added', keepFiringFor: omitted }),
        alert({ name: 'BothOmitted', keepFiringFor: omitted }),
      ],
      [
        alert({ name: 'EquivMinutes', keepFiringFor: fixed('90s') }),
        alert({ name: 'EquivHours', keepFiringFor: fixed('60m') }),
        alert({ name: 'EquivDays', keepFiringFor: fixed('24h') }),
        alert({ name: 'EquivWeeks', keepFiringFor: fixed('7d') }),
        alert({ name: 'EquivZero', keepFiringFor: fixed('0ms') }),
        alert({ name: 'Longer', keepFiringFor: fixed('10m') }),
        alert({ name: 'Added', keepFiringFor: fixed('2m') }),
        alert({ name: 'BothOmitted', keepFiringFor: omitted }),
      ],
    );

    expect(result.status).toBe('compared');
    expect(result.changes).toEqual([]);
    expect(result.unresolved).toEqual([]);
  });

  it('ignores changes to initial for duration when keep_firing_for is unchanged', () => {
    const result = compare(
      [alert({ keepFiringFor: fixed('5m'), forDuration: fixed('10m') })],
      [alert({ keepFiringFor: fixed('300s'), forDuration: omitted })],
    );

    expect(result.changes).toEqual([]);
    expect(result.unresolved).toEqual([]);
  });

  it('keeps identical alert names in different groups and recording rules separate', () => {
    const result = compare(
      [
        alert({ group: 'api', name: 'SharedName', keepFiringFor: fixed('5m') }),
        alert({ group: 'worker', name: 'SharedName', keepFiringFor: fixed('5m') }),
        alert({ kind: 'recording', name: 'SharedName', file: 'recordings.yml', line: 3 }),
      ],
      [
        alert({ group: 'api', name: 'SharedName', keepFiringFor: fixed('5m') }),
        alert({ group: 'worker', name: 'SharedName', keepFiringFor: fixed('1m') }),
        alert({
          kind: 'recording',
          name: 'SharedName',
          file: 'recordings.yml',
          line: 9,
          keepFiringFor: omitted,
        }),
      ],
    );

    expect(result.changes).toEqual([
      {
        ruleset: 'production',
        group: 'worker',
        alert: 'SharedName',
        kind: 'shortened',
        previousDurationMs: 300_000,
        currentDurationMs: 60_000,
        previousLocations: [{ file: 'rules/api.yml', line: 12 }],
        currentLocations: [{ file: 'rules/api.yml', line: 12 }],
        policyDecision: 'not_evaluated',
      },
    ]);
  });

  it('ignores disappeared alerts so alert-loss comparison stays separate', () => {
    expect(compare([alert({ keepFiringFor: fixed('5m') })], []).changes).toEqual([]);
  });

  it('distinguishes known omission from incomplete inventory or missing metadata', () => {
    const head = complete([alert()]);
    for (const base of [{ status: 'omitted' as const }, { status: 'parse_failed' as const }]) {
      expect(compareAlertKeepFiringLoss({ base, head })).toEqual({
        validatorVersion: ALERT_KEEP_FIRING_LOSS_VERSION,
        evidenceCeiling: 'static_tool',
        status: 'incomplete',
        unavailable: ['base'],
        changes: [],
        unresolved: [],
      });
    }

    const { keepFiringFor: _ignored, ...absentBase } = alert({ name: 'AbsentField' });
    void _ignored;

    const missingMetadata = compare(
      [alert({ name: 'ExplicitUnknown', keepFiringFor: unknown }), absentBase],
      [
        alert({ name: 'ExplicitUnknown', keepFiringFor: omitted }),
        alert({ name: 'AbsentField', keepFiringFor: fixed('1m') }),
      ],
    );
    expect(missingMetadata.changes).toEqual([]);
    expect(missingMetadata.unresolved).toEqual([
      {
        ruleset: 'production',
        group: 'api',
        alert: 'AbsentField',
        reason: 'incomplete-observation',
        previousLocations: [{ file: 'rules/api.yml', line: 12 }],
        currentLocations: [{ file: 'rules/api.yml', line: 12 }],
      },
      {
        ruleset: 'production',
        group: 'api',
        alert: 'ExplicitUnknown',
        reason: 'incomplete-observation',
        previousLocations: [{ file: 'rules/api.yml', line: 12 }],
        currentLocations: [{ file: 'rules/api.yml', line: 12 }],
      },
    ]);
  });

  it('marks conflicting multiple declarations as ambiguous and merges agreeing declarations', () => {
    const agreeing = compare(
      [
        alert({ file: 'rules/b.yml', line: 2, keepFiringFor: fixed('5m') }),
        alert({ file: 'rules/a.yml', line: 1, keepFiringFor: fixed('300s') }),
      ],
      [alert({ file: 'rules/c.yml', line: 4, keepFiringFor: fixed('1m') })],
    );
    expect(agreeing.unresolved).toEqual([]);
    expect(agreeing.changes[0]?.previousLocations).toEqual([
      { file: 'rules/a.yml', line: 1 },
      { file: 'rules/b.yml', line: 2 },
    ]);

    const conflicting = compare(
      [
        alert({ file: 'rules/a.yml', line: 1, keepFiringFor: fixed('5m') }),
        alert({ file: 'rules/b.yml', line: 2, keepFiringFor: fixed('2m') }),
      ],
      [alert({ file: 'rules/c.yml', line: 4, keepFiringFor: fixed('1m') })],
    );
    expect(conflicting.changes).toEqual([]);
    expect(conflicting.unresolved).toEqual([
      {
        ruleset: 'production',
        group: 'api',
        alert: 'HighLatency',
        reason: 'ambiguous-multiple-declarations',
        previousLocations: [
          { file: 'rules/a.yml', line: 1 },
          { file: 'rules/b.yml', line: 2 },
        ],
        currentLocations: [{ file: 'rules/c.yml', line: 4 }],
      },
    ]);
  });

  it('prioritizes unknown observations over conflicts regardless of declaration order on either side', () => {
    const a = alert({ file: 'rules/a.yml', line: 1, keepFiringFor: fixed('5m') });
    const b = alert({ file: 'rules/b.yml', line: 2, keepFiringFor: fixed('2m') });
    const { keepFiringFor: _ignored, ...absent } = alert({ file: 'rules/c.yml', line: 3 });
    void _ignored;
    const single = [alert({ file: 'rules/d.yml', line: 4, keepFiringFor: fixed('1m') })];
    const orders = [
      [a, b, absent],
      [absent, a, b],
      [a, absent, b],
    ];

    for (const side of ['base', 'head'] as const) {
      const results = orders.map((rules) =>
        side === 'base' ? compare(rules, single) : compare(single, rules),
      );
      expect(results[1]).toEqual(results[0]);
      expect(results[2]).toEqual(results[0]);
      expect(results[0]?.changes).toEqual([]);
      expect(results[0]?.unresolved).toEqual([
        {
          ruleset: 'production',
          group: 'api',
          alert: 'HighLatency',
          reason: 'incomplete-observation',
          previousLocations:
            side === 'base'
              ? [
                  { file: 'rules/a.yml', line: 1 },
                  { file: 'rules/b.yml', line: 2 },
                  { file: 'rules/c.yml', line: 3 },
                ]
              : [{ file: 'rules/d.yml', line: 4 }],
          currentLocations:
            side === 'head'
              ? [
                  { file: 'rules/a.yml', line: 1 },
                  { file: 'rules/b.yml', line: 2 },
                  { file: 'rules/c.yml', line: 3 },
                ]
              : [{ file: 'rules/d.yml', line: 4 }],
        },
      ]);
    }
  });

  it('is deterministic under reordering and rejects overflow or malformed durations', () => {
    const a = alert({ group: 'api', name: 'A', keepFiringFor: fixed('5m') });
    const b = alert({ group: 'worker', name: 'B', keepFiringFor: fixed('5m') });
    expect(
      compare(
        [a, b],
        [
          { ...a, keepFiringFor: fixed('1m') },
          { ...b, keepFiringFor: omitted },
        ],
      ),
    ).toEqual(
      compare(
        [b, a],
        [
          { ...b, keepFiringFor: omitted },
          { ...a, keepFiringFor: fixed('1m') },
        ],
      ),
    );

    for (const bad of ['300000000y', '9999999999999999ms', '-5m', '1.5m', '1s1m', '5mo', '']) {
      expect(() =>
        compare([alert({ keepFiringFor: fixed(bad) })], [alert({ keepFiringFor: fixed('1m') })]),
      ).toThrow('invalid normalized input');
    }

    expect(() =>
      compare(
        [alert({ keepFiringFor: fixed('5m') })],
        [alert({ forDuration: fixed('300000000y') })],
      ),
    ).toThrow('invalid normalized input');
  });
});
