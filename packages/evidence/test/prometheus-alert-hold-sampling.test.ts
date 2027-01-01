import { describe, expect, it } from 'vitest';
import {
  PROMETHEUS_ALERT_HOLD_SAMPLING_LIMITS,
  PROMETHEUS_ALERT_HOLD_SAMPLING_VERSION,
  calculateEarliestAlertEvaluation,
  comparePrometheusAlertHoldSampling,
  type PrometheusAlertHoldGroupDeclaration,
  type PrometheusAlertHoldRuleDeclaration,
  type PrometheusAlertHoldSamplingInventory,
  type PrometheusGlobalEvaluationInterval,
  type PrometheusHoldDurationObservation,
} from '../src/prometheus-alert-hold-sampling.js';

const fixed = (duration: string): PrometheusHoldDurationObservation => ({
  status: 'fixed',
  duration,
});
const omitted: PrometheusHoldDurationObservation = { status: 'omitted' };
const unknown: PrometheusHoldDurationObservation = { status: 'unknown' };

const group = (
  overrides: Partial<PrometheusAlertHoldGroupDeclaration> = {},
): PrometheusAlertHoldGroupDeclaration => ({
  ruleset: 'production',
  group: 'api',
  file: 'rules/api.yml',
  line: 2,
  interval: fixed('30s'),
  ...overrides,
});

const alert = (
  overrides: Partial<PrometheusAlertHoldRuleDeclaration> = {},
): PrometheusAlertHoldRuleDeclaration => ({
  ruleset: 'production',
  group: 'api',
  alert: 'HighLatency',
  file: 'rules/api.yml',
  line: 10,
  forDuration: fixed('1m'),
  ...overrides,
});

const complete = (
  groups: readonly PrometheusAlertHoldGroupDeclaration[],
  alerts: readonly PrometheusAlertHoldRuleDeclaration[],
  globalEvaluationInterval?: PrometheusGlobalEvaluationInterval,
): PrometheusAlertHoldSamplingInventory => ({
  status: 'complete',
  groups,
  alerts,
  ...(globalEvaluationInterval !== undefined ? { globalEvaluationInterval } : {}),
});

const compare = (
  baseGroups: readonly PrometheusAlertHoldGroupDeclaration[],
  baseAlerts: readonly PrometheusAlertHoldRuleDeclaration[],
  headGroups: readonly PrometheusAlertHoldGroupDeclaration[],
  headAlerts: readonly PrometheusAlertHoldRuleDeclaration[],
  defaults: {
    readonly base?: PrometheusGlobalEvaluationInterval;
    readonly head?: PrometheusGlobalEvaluationInterval;
  } = {},
) =>
  comparePrometheusAlertHoldSampling({
    base: complete(baseGroups, baseAlerts, defaults.base),
    head: complete(headGroups, headAlerts, defaults.head),
  });

describe('Prometheus alert hold sampling comparison', () => {
  it('calculates exact earliest eligible evaluation for nondivisible, exact-multiple, zero-hold, and large integer durations', () => {
    expect(
      calculateEarliestAlertEvaluation({ evaluationInterval: '30s', forDuration: '45s' }),
    ).toEqual({
      evaluationIntervalMs: 30_000,
      holdDurationMs: 45_000,
      intervalsAfterFirstTrue: 2,
      earliestFireOffsetMs: 60_000,
    });

    expect(
      calculateEarliestAlertEvaluation({ evaluationInterval: '30s', forDuration: '1m' }),
    ).toEqual({
      evaluationIntervalMs: 30_000,
      holdDurationMs: 60_000,
      intervalsAfterFirstTrue: 2,
      earliestFireOffsetMs: 60_000,
    });

    expect(
      calculateEarliestAlertEvaluation({ evaluationInterval: '30s', forDuration: '0s' }),
    ).toEqual({
      evaluationIntervalMs: 30_000,
      holdDurationMs: 0,
      intervalsAfterFirstTrue: 0,
      earliestFireOffsetMs: 0,
    });

    expect(
      calculateEarliestAlertEvaluation({ evaluationInterval: '30s', forDuration: '1ms' }),
    ).toEqual({
      evaluationIntervalMs: 30_000,
      holdDurationMs: 1,
      intervalsAfterFirstTrue: 1,
      earliestFireOffsetMs: 30_000,
    });

    expect(
      calculateEarliestAlertEvaluation({ evaluationInterval: '30s', forDuration: '30s1ms' }),
    ).toEqual({
      evaluationIntervalMs: 30_000,
      holdDurationMs: 30_001,
      intervalsAfterFirstTrue: 2,
      earliestFireOffsetMs: 60_000,
    });

    // Compound units and exact BigInt arithmetic near 2^52 ms without floating-point precision loss.
    expect(
      calculateEarliestAlertEvaluation({
        evaluationInterval: '1h2m3s4ms',
        forDuration: '1h2m3s4ms',
      }),
    ).toEqual({
      evaluationIntervalMs: 3_723_004,
      holdDurationMs: 3_723_004,
      intervalsAfterFirstTrue: 1,
      earliestFireOffsetMs: 3_723_004,
    });

    expect(
      calculateEarliestAlertEvaluation({
        evaluationInterval: '4503599627370495ms',
        forDuration: '4503599627370496ms',
      }),
    ).toEqual({
      evaluationIntervalMs: 4_503_599_627_370_495,
      holdDurationMs: 4_503_599_627_370_496,
      intervalsAfterFirstTrue: 2,
      earliestFireOffsetMs: 9_007_199_254_740_990,
    });
  });

  it('surfaces newly delayed firing even when declared hold decreases and preserves rule and group locations', () => {
    const result = compare(
      [group({ file: 'rules/base-group.yml', line: 3, interval: fixed('30s') })],
      [alert({ file: 'rules/base-alerts.yml', line: 14, forDuration: fixed('5m') })],
      [group({ file: 'rules/head-group.yml', line: 7, interval: fixed('2m') })],
      [alert({ file: 'rules/head-alerts.yml', line: 22, forDuration: fixed('4m30s') })],
    );

    expect(result).toEqual({
      validatorVersion: PROMETHEUS_ALERT_HOLD_SAMPLING_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'compared',
      summary: {
        retainedAlerts: 1,
        comparedAlerts: 1,
        delayedAlerts: 1,
        earlierAlerts: 0,
        unchangedAlerts: 0,
        unresolvedAlerts: 0,
      },
      delayed: [
        {
          ruleset: 'production',
          group: 'api',
          alert: 'HighLatency',
          delayDeltaMs: 60_000,
          declaredHoldDeltaMs: -30_000,
          declaredHoldDecreased: true,
          previous: {
            evaluationIntervalMs: 30_000,
            holdDurationMs: 300_000,
            intervalsAfterFirstTrue: 10,
            earliestFireOffsetMs: 300_000,
            intervalSource: 'group',
            holdSource: 'fixed',
            ruleLocation: { file: 'rules/base-alerts.yml', line: 14 },
            groupLocation: { file: 'rules/base-group.yml', line: 3 },
          },
          current: {
            evaluationIntervalMs: 120_000,
            holdDurationMs: 270_000,
            intervalsAfterFirstTrue: 3,
            earliestFireOffsetMs: 360_000,
            intervalSource: 'group',
            holdSource: 'fixed',
            ruleLocation: { file: 'rules/head-alerts.yml', line: 22 },
            groupLocation: { file: 'rules/head-group.yml', line: 7 },
          },
          policyDecision: 'not_evaluated',
        },
      ],
      totalDelayed: 1,
      delayedTruncated: false,
      unresolved: [],
      totalUnresolved: 0,
      unresolvedTruncated: false,
    });
  });

  it('handles nondivisible durations, exact multiples, and zero-to-nonzero transitions', () => {
    const result = compare(
      [
        group({ group: 'exact', interval: fixed('1m') }),
        group({ group: 'nondivisible', interval: fixed('30s') }),
        group({ group: 'zero-to-nonzero', interval: fixed('45s') }),
      ],
      [
        alert({ group: 'exact', alert: 'ExactMultiple', forDuration: fixed('2m') }),
        alert({ group: 'nondivisible', alert: 'NonDivisible', forDuration: fixed('45s') }),
        alert({ group: 'zero-to-nonzero', alert: 'ZeroToOneMs', forDuration: omitted }),
      ],
      [
        group({ group: 'exact', interval: fixed('90s') }),
        group({ group: 'nondivisible', interval: fixed('40s') }),
        group({ group: 'zero-to-nonzero', interval: fixed('45s') }),
      ],
      [
        alert({ group: 'exact', alert: 'ExactMultiple', forDuration: fixed('3m') }),
        alert({ group: 'nondivisible', alert: 'NonDivisible', forDuration: fixed('45s') }),
        alert({ group: 'zero-to-nonzero', alert: 'ZeroToOneMs', forDuration: fixed('1ms') }),
      ],
    );

    expect(result.status).toBe('compared');
    expect(result.summary).toEqual({
      retainedAlerts: 3,
      comparedAlerts: 3,
      delayedAlerts: 3,
      earlierAlerts: 0,
      unchangedAlerts: 0,
      unresolvedAlerts: 0,
    });
    expect(
      result.delayed.map((entry) => ({
        alert: entry.alert,
        prevMs: entry.previous.earliestFireOffsetMs,
        currMs: entry.current.earliestFireOffsetMs,
        delayDeltaMs: entry.delayDeltaMs,
        holdSourceBefore: entry.previous.holdSource,
      })),
    ).toEqual([
      {
        alert: 'ExactMultiple',
        prevMs: 120_000,
        currMs: 180_000,
        delayDeltaMs: 60_000,
        holdSourceBefore: 'fixed',
      },
      {
        alert: 'NonDivisible',
        prevMs: 60_000,
        currMs: 80_000,
        delayDeltaMs: 20_000,
        holdSourceBefore: 'fixed',
      },
      {
        alert: 'ZeroToOneMs',
        prevMs: 0,
        currMs: 45_000,
        delayDeltaMs: 45_000,
        holdSourceBefore: 'omitted',
      },
    ]);
  });

  it('classifies zero hold, faster cadence offsetting longer hold, and unchanged effective delay without false delay findings', () => {
    const result = compare(
      [
        group({ group: 'zero-fixed', interval: fixed('15s') }),
        group({ group: 'zero-omitted', interval: fixed('15s') }),
        group({ group: 'nonzero-to-zero', interval: fixed('30s') }),
        group({ group: 'faster-offset', interval: fixed('1m') }),
        group({ group: 'faster-exact-match', interval: fixed('1m') }),
        group({ group: 'same-bucket', interval: fixed('1m') }),
        group({ group: 'unit-equiv', interval: fixed('1m30s') }),
      ],
      [
        alert({ group: 'zero-fixed', alert: 'ZeroFixed', forDuration: fixed('0s') }),
        alert({ group: 'zero-omitted', alert: 'ZeroOmitted', forDuration: omitted }),
        alert({ group: 'nonzero-to-zero', alert: 'DropHold', forDuration: fixed('15s') }),
        alert({ group: 'faster-offset', alert: 'FasterWins', forDuration: fixed('70s') }),
        alert({ group: 'faster-exact-match', alert: 'ExactOffset', forDuration: fixed('70s') }),
        alert({ group: 'same-bucket', alert: 'SameBucket', forDuration: fixed('65s') }),
        alert({ group: 'unit-equiv', alert: 'UnitEquiv', forDuration: fixed('3m') }),
      ],
      [
        group({ group: 'zero-fixed', interval: fixed('5m') }),
        group({ group: 'zero-omitted', interval: fixed('5m') }),
        group({ group: 'nonzero-to-zero', interval: fixed('2m') }),
        group({ group: 'faster-offset', interval: fixed('30s') }),
        group({ group: 'faster-exact-match', interval: fixed('30s') }),
        group({ group: 'same-bucket', interval: fixed('1m') }),
        group({ group: 'unit-equiv', interval: fixed('90s') }),
      ],
      [
        alert({ group: 'zero-fixed', alert: 'ZeroFixed', forDuration: fixed('0') }),
        alert({ group: 'zero-omitted', alert: 'ZeroOmitted', forDuration: fixed('0ms') }),
        // Base: 30s -> Head: 0s (relative to first true sample) -> earlier!
        alert({ group: 'nonzero-to-zero', alert: 'DropHold', forDuration: omitted }),
        // Base: ceil(70/60)*60 = 120s. Head: ceil(80/30)*30 = 90s -> earlier!
        alert({ group: 'faster-offset', alert: 'FasterWins', forDuration: fixed('80s') }),
        // Base: ceil(70/60)*60 = 120s. Head: ceil(100/30)*30 = 120s -> unchanged!
        alert({ group: 'faster-exact-match', alert: 'ExactOffset', forDuration: fixed('100s') }),
        // Base: ceil(65/60)*60 = 120s. Head: ceil(115/60)*60 = 120s -> unchanged!
        alert({ group: 'same-bucket', alert: 'SameBucket', forDuration: fixed('115s') }),
        alert({ group: 'unit-equiv', alert: 'UnitEquiv', forDuration: fixed('180s') }),
      ],
    );

    expect(result.status).toBe('compared');
    expect(result.delayed).toEqual([]);
    expect(result.unresolved).toEqual([]);
    expect(result.summary).toEqual({
      retainedAlerts: 7,
      comparedAlerts: 7,
      delayedAlerts: 0,
      earlierAlerts: 2,
      unchangedAlerts: 5,
      unresolvedAlerts: 0,
    });
  });

  it('resolves omitted group intervals via explicit effectiveInterval or globalEvaluationInterval and flags missing or unknown inputs', () => {
    const { interval: _unusedInterval, ...absentIntervalGroup } = group({
      group: 'absent-interval',
    });
    void _unusedInterval;
    const { forDuration: _unusedFor, ...absentForAlert } = alert({
      group: 'known-group',
      alert: 'AbsentFor',
    });
    void _unusedFor;

    const result = compare(
      [
        group({ group: 'effective-resolved', interval: omitted, effectiveInterval: fixed('30s') }),
        group({ group: 'global-resolved', interval: omitted }),
        group({ group: 'omitted-no-default', interval: omitted }),
        group({ group: 'unknown-interval', interval: unknown }),
        absentIntervalGroup,
        group({ group: 'known-group', interval: fixed('30s') }),
        group({
          group: 'omitted-unknown-effective',
          interval: omitted,
          effectiveInterval: unknown,
        }),
      ],
      [
        alert({ group: 'effective-resolved', alert: 'EffAlert', forDuration: fixed('1m') }),
        alert({ group: 'global-resolved', alert: 'GlobalAlert', forDuration: fixed('1m') }),
        alert({ group: 'omitted-no-default', alert: 'OmittedNoDefault', forDuration: fixed('1m') }),
        alert({ group: 'missing-group', alert: 'MissingGroup', forDuration: fixed('1m') }),
        alert({ group: 'unknown-interval', alert: 'UnknownInt', forDuration: fixed('1m') }),
        alert({ group: 'absent-interval', alert: 'AbsentInt', forDuration: fixed('1m') }),
        alert({ group: 'known-group', alert: 'UnknownFor', forDuration: unknown }),
        absentForAlert,
        alert({
          group: 'omitted-unknown-effective',
          alert: 'OmittedUnknownEff',
          forDuration: fixed('1m'),
        }),
      ],
      [
        group({ group: 'effective-resolved', interval: fixed('2m') }),
        group({ group: 'global-resolved', interval: omitted }),
        group({ group: 'omitted-no-default', interval: fixed('2m') }),
        group({ group: 'unknown-interval', interval: fixed('1m') }),
        group({ group: 'absent-interval', interval: fixed('1m') }),
        group({ group: 'known-group', interval: fixed('1m') }),
        group({ group: 'omitted-unknown-effective', interval: fixed('1m') }),
      ],
      [
        alert({ group: 'effective-resolved', alert: 'EffAlert', forDuration: fixed('1m') }),
        alert({ group: 'global-resolved', alert: 'GlobalAlert', forDuration: fixed('1m') }),
        alert({ group: 'omitted-no-default', alert: 'OmittedNoDefault', forDuration: fixed('1m') }),
        alert({ group: 'missing-group', alert: 'MissingGroup', forDuration: fixed('1m') }),
        alert({ group: 'unknown-interval', alert: 'UnknownInt', forDuration: fixed('1m') }),
        alert({ group: 'absent-interval', alert: 'AbsentInt', forDuration: fixed('1m') }),
        alert({ group: 'known-group', alert: 'UnknownFor', forDuration: fixed('2m') }),
        alert({ group: 'known-group', alert: 'AbsentFor', forDuration: fixed('2m') }),
        alert({
          group: 'omitted-unknown-effective',
          alert: 'OmittedUnknownEff',
          forDuration: fixed('1m'),
        }),
      ],
      {
        head: { status: 'fixed', duration: '2m' },
      },
    );

    expect(result.status).toBe('compared');
    expect(result.delayed).toHaveLength(1);
    expect(result.delayed[0]).toMatchObject({
      group: 'effective-resolved',
      alert: 'EffAlert',
      delayDeltaMs: 60_000,
      previous: { intervalSource: 'effective', earliestFireOffsetMs: 60_000 },
      current: { intervalSource: 'group', earliestFireOffsetMs: 120_000 },
    });

    expect(
      result.unresolved.map((entry) => ({
        group: entry.group,
        alert: entry.alert,
        reason: entry.reason,
        prevGroupLocs: entry.previousGroupLocations,
        currGroupLocs: entry.currentGroupLocations,
      })),
    ).toEqual([
      {
        group: 'absent-interval',
        alert: 'AbsentInt',
        reason: 'unknown-group-interval',
        prevGroupLocs: [{ file: 'rules/api.yml', line: 2 }],
        currGroupLocs: [{ file: 'rules/api.yml', line: 2 }],
      },
      {
        group: 'global-resolved',
        alert: 'GlobalAlert',
        reason: 'missing-group-interval',
        prevGroupLocs: [{ file: 'rules/api.yml', line: 2 }],
        currGroupLocs: [{ file: 'rules/api.yml', line: 2 }],
      },
      {
        group: 'known-group',
        alert: 'AbsentFor',
        reason: 'unknown-for-duration',
        prevGroupLocs: [{ file: 'rules/api.yml', line: 2 }],
        currGroupLocs: [{ file: 'rules/api.yml', line: 2 }],
      },
      {
        group: 'known-group',
        alert: 'UnknownFor',
        reason: 'unknown-for-duration',
        prevGroupLocs: [{ file: 'rules/api.yml', line: 2 }],
        currGroupLocs: [{ file: 'rules/api.yml', line: 2 }],
      },
      {
        group: 'missing-group',
        alert: 'MissingGroup',
        reason: 'missing-group-interval',
        prevGroupLocs: [],
        currGroupLocs: [],
      },
      {
        group: 'omitted-no-default',
        alert: 'OmittedNoDefault',
        reason: 'missing-group-interval',
        prevGroupLocs: [{ file: 'rules/api.yml', line: 2 }],
        currGroupLocs: [{ file: 'rules/api.yml', line: 2 }],
      },
      {
        group: 'omitted-unknown-effective',
        alert: 'OmittedUnknownEff',
        reason: 'unknown-group-interval',
        prevGroupLocs: [{ file: 'rules/api.yml', line: 2 }],
        currGroupLocs: [{ file: 'rules/api.yml', line: 2 }],
      },
      {
        group: 'unknown-interval',
        alert: 'UnknownInt',
        reason: 'unknown-group-interval',
        prevGroupLocs: [{ file: 'rules/api.yml', line: 2 }],
        currGroupLocs: [{ file: 'rules/api.yml', line: 2 }],
      },
    ]);

    // When both base and head supply a global default where effective delay stays equal (45s on 30s -> 60s, 45s on 1m -> 60s).
    const resolvedWithGlobal = compare(
      [group({ group: 'global-only', interval: omitted })],
      [alert({ group: 'global-only', alert: 'GlobalAlert', forDuration: fixed('45s') })],
      [group({ group: 'global-only', interval: omitted })],
      [alert({ group: 'global-only', alert: 'GlobalAlert', forDuration: fixed('45s') })],
      {
        base: { status: 'fixed', duration: '30s' },
        head: { status: 'fixed', duration: '1m' },
      },
    );
    expect(resolvedWithGlobal.status).toBe('compared');
    expect(resolvedWithGlobal.unresolved).toEqual([]);
    expect(resolvedWithGlobal.delayed).toEqual([]);
    expect(resolvedWithGlobal.summary.unchangedAlerts).toBe(1);

    // Zero hold still reports missing-group-interval when group cadence is absent.
    const zeroHoldMissingInterval = compare(
      [group({ group: 'head-missing', interval: fixed('30s') })],
      [alert({ group: 'head-missing', alert: 'ZeroHoldHeadMissing', forDuration: fixed('0s') })],
      [],
      [alert({ group: 'head-missing', alert: 'ZeroHoldHeadMissing', forDuration: fixed('0s') })],
    );
    expect(zeroHoldMissingInterval.status).toBe('compared');
    expect(zeroHoldMissingInterval.delayed).toEqual([]);
    expect(zeroHoldMissingInterval.unresolved).toHaveLength(1);
    expect(zeroHoldMissingInterval.unresolved[0]).toMatchObject({
      reason: 'missing-group-interval',
      previousGroupLocations: [{ file: 'rules/api.yml', line: 2 }],
      currentGroupLocations: [],
    });
  });

  it('resolves globalEvaluationInterval on both sides when effective delay actually increases', () => {
    const result = compare(
      [group({ group: 'global-only', interval: omitted })],
      [alert({ group: 'global-only', alert: 'GlobalAlert', forDuration: fixed('45s') })],
      [group({ group: 'global-only', interval: omitted })],
      [alert({ group: 'global-only', alert: 'GlobalAlert', forDuration: fixed('45s') })],
      {
        base: { status: 'fixed', duration: '30s' },
        head: { status: 'fixed', duration: '90s' },
      },
    );

    expect(result.status).toBe('compared');
    expect(result.unresolved).toEqual([]);
    expect(result.delayed).toHaveLength(1);
    expect(result.delayed[0]).toMatchObject({
      delayDeltaMs: 30_000,
      previous: { intervalSource: 'global_default', earliestFireOffsetMs: 60_000 },
      current: { intervalSource: 'global_default', earliestFireOffsetMs: 90_000 },
    });
  });

  it('surfaces duplicate group and alert identities as unresolved while preserving all locations and isolating unrelated alerts', () => {
    const result = compare(
      [
        group({ group: 'dup-group', file: 'rules/g2.yml', line: 8, interval: fixed('30s') }),
        group({ group: 'dup-group', file: 'rules/g1.yml', line: 2, interval: fixed('30s') }),
        group({ group: 'dup-alert-group', file: 'rules/a.yml', line: 1, interval: fixed('30s') }),
        group({
          ruleset: 'staging',
          group: 'clean',
          file: 'rules/s.yml',
          line: 1,
          interval: fixed('30s'),
        }),
        group({
          ruleset: 'production',
          group: 'clean',
          file: 'rules/p.yml',
          line: 1,
          interval: fixed('30s'),
        }),
      ],
      [
        alert({ group: 'dup-group', alert: 'InDupGroup', file: 'rules/a1.yml', line: 12 }),
        alert({
          group: 'dup-alert-group',
          alert: 'DupAlert',
          file: 'rules/a2.yml',
          line: 20,
          forDuration: fixed('1m'),
        }),
        alert({
          group: 'dup-alert-group',
          alert: 'DupAlert',
          file: 'rules/a1.yml',
          line: 5,
          forDuration: fixed('5m'),
        }),
        alert({ ruleset: 'staging', group: 'clean', alert: 'SameName', forDuration: fixed('1m') }),
        alert({
          ruleset: 'production',
          group: 'clean',
          alert: 'SameName',
          forDuration: fixed('1m'),
        }),
      ],
      [
        group({ group: 'dup-group', file: 'rules/g1.yml', line: 2, interval: fixed('2m') }),
        group({ group: 'dup-alert-group', file: 'rules/a.yml', line: 1, interval: fixed('2m') }),
        group({
          ruleset: 'staging',
          group: 'clean',
          file: 'rules/s.yml',
          line: 1,
          interval: fixed('30s'),
        }),
        group({
          ruleset: 'production',
          group: 'clean',
          file: 'rules/p.yml',
          line: 1,
          interval: fixed('2m'),
        }),
      ],
      [
        alert({ group: 'dup-group', alert: 'InDupGroup', file: 'rules/a1.yml', line: 12 }),
        alert({
          group: 'dup-alert-group',
          alert: 'DupAlert',
          file: 'rules/a1.yml',
          line: 5,
          forDuration: fixed('1m'),
        }),
        alert({ ruleset: 'staging', group: 'clean', alert: 'SameName', forDuration: fixed('1m') }),
        alert({
          ruleset: 'production',
          group: 'clean',
          alert: 'SameName',
          forDuration: fixed('1m'),
        }),
      ],
    );

    expect(result.status).toBe('compared');
    expect(result.summary).toEqual({
      retainedAlerts: 4,
      comparedAlerts: 2,
      delayedAlerts: 1,
      earlierAlerts: 0,
      unchangedAlerts: 1,
      unresolvedAlerts: 2,
    });
    expect(result.delayed.map((entry) => [entry.ruleset, entry.group, entry.alert])).toEqual([
      ['production', 'clean', 'SameName'],
    ]);
    expect(result.unresolved).toEqual([
      {
        ruleset: 'production',
        group: 'dup-alert-group',
        alert: 'DupAlert',
        reason: 'duplicate-alert-identity',
        previousRuleLocations: [
          { file: 'rules/a1.yml', line: 5 },
          { file: 'rules/a2.yml', line: 20 },
        ],
        currentRuleLocations: [{ file: 'rules/a1.yml', line: 5 }],
        previousGroupLocations: [{ file: 'rules/a.yml', line: 1 }],
        currentGroupLocations: [{ file: 'rules/a.yml', line: 1 }],
        locationsTruncated: false,
      },
      {
        ruleset: 'production',
        group: 'dup-group',
        alert: 'InDupGroup',
        reason: 'duplicate-group-identity',
        previousRuleLocations: [{ file: 'rules/a1.yml', line: 12 }],
        currentRuleLocations: [{ file: 'rules/a1.yml', line: 12 }],
        previousGroupLocations: [
          { file: 'rules/g1.yml', line: 2 },
          { file: 'rules/g2.yml', line: 8 },
        ],
        currentGroupLocations: [{ file: 'rules/g1.yml', line: 2 }],
        locationsTruncated: false,
      },
    ]);
  });

  it('returns incomplete when base or head inventory is omitted or failed to parse', () => {
    const valid = complete([group()], [alert()]);

    expect(
      comparePrometheusAlertHoldSampling({ base: { status: 'omitted' }, head: valid }),
    ).toEqual({
      validatorVersion: PROMETHEUS_ALERT_HOLD_SAMPLING_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable: ['base'],
      summary: {
        retainedAlerts: 0,
        comparedAlerts: 0,
        delayedAlerts: 0,
        earlierAlerts: 0,
        unchangedAlerts: 0,
        unresolvedAlerts: 0,
      },
      delayed: [],
      totalDelayed: 0,
      delayedTruncated: false,
      unresolved: [],
      totalUnresolved: 0,
      unresolvedTruncated: false,
    });

    expect(
      comparePrometheusAlertHoldSampling({
        base: { status: 'parse_failed' },
        head: { status: 'omitted' },
      }),
    ).toMatchObject({
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable: ['base', 'head'],
    });
  });

  it('is deterministic under reordered inventories and does not mutate caller inputs', () => {
    const baseGroups = [
      group({
        ruleset: 'alpha',
        group: 'g1',
        file: 'rules/a.yml',
        line: 1,
        interval: fixed('30s'),
      }),
      group({ ruleset: 'beta', group: 'g2', file: 'rules/b.yml', line: 1, interval: fixed('15s') }),
      group({
        ruleset: 'gamma',
        group: 'dup',
        file: 'rules/c2.yml',
        line: 9,
        interval: fixed('30s'),
      }),
      group({
        ruleset: 'gamma',
        group: 'dup',
        file: 'rules/c1.yml',
        line: 3,
        interval: fixed('30s'),
      }),
    ];
    const baseAlerts = [
      alert({ ruleset: 'alpha', group: 'g1', alert: 'A', forDuration: fixed('1m') }),
      alert({ ruleset: 'beta', group: 'g2', alert: 'B', forDuration: fixed('50s') }),
      alert({ ruleset: 'gamma', group: 'dup', alert: 'C', forDuration: fixed('1m') }),
      alert({ ruleset: 'alpha', group: 'g1', alert: 'Removed', forDuration: fixed('1m') }),
    ];
    const headGroups = [
      group({ ruleset: 'alpha', group: 'g1', file: 'rules/a.yml', line: 1, interval: fixed('2m') }),
      group({ ruleset: 'beta', group: 'g2', file: 'rules/b.yml', line: 1, interval: fixed('45s') }),
      group({
        ruleset: 'gamma',
        group: 'dup',
        file: 'rules/c1.yml',
        line: 3,
        interval: fixed('2m'),
      }),
    ];
    const headAlerts = [
      alert({ ruleset: 'alpha', group: 'g1', alert: 'A', forDuration: fixed('1m') }),
      alert({ ruleset: 'beta', group: 'g2', alert: 'B', forDuration: fixed('46s') }),
      alert({ ruleset: 'gamma', group: 'dup', alert: 'C', forDuration: fixed('1m') }),
      alert({ ruleset: 'alpha', group: 'g1', alert: 'Added', forDuration: fixed('5m') }),
    ];

    const baseSnapshot = structuredClone({ baseGroups, baseAlerts });
    const forward = compare(baseGroups, baseAlerts, headGroups, headAlerts);
    const reversed = compare(
      [...baseGroups].reverse(),
      [...baseAlerts].reverse(),
      [...headGroups].reverse(),
      [...headAlerts].reverse(),
    );

    expect(forward).toEqual(reversed);
    expect({ baseGroups, baseAlerts }).toEqual(baseSnapshot);
  });

  it('bounds delayed, unresolved, and duplicate location outputs deterministically', () => {
    const delayedLimit = PROMETHEUS_ALERT_HOLD_SAMPLING_LIMITS.maxDelayedOutput;
    const baseGroups = [group({ interval: fixed('30s') })];
    const headGroups = [group({ interval: fixed('2m') })];
    const baseAlerts = Array.from({ length: delayedLimit + 5 }, (_, index) =>
      alert({
        alert: `Alert_${String(index).padStart(4, '0')}`,
        line: index + 1,
        forDuration: fixed('1m'),
      }),
    );
    const headAlerts = baseAlerts.map((entry) => ({ ...entry }));

    const forward = compare(baseGroups, baseAlerts, headGroups, headAlerts);
    const reversed = compare(
      baseGroups,
      [...baseAlerts].reverse(),
      headGroups,
      [...headAlerts].reverse(),
    );

    expect(forward).toEqual(reversed);
    expect(forward.status).toBe('compared');
    expect(forward.delayed).toHaveLength(delayedLimit);
    expect(forward.totalDelayed).toBe(delayedLimit + 5);
    expect(forward.delayedTruncated).toBe(true);
    expect(forward.delayed[0]?.alert).toBe('Alert_0000');
    expect(forward.delayed[delayedLimit - 1]?.alert).toBe(
      `Alert_${String(delayedLimit - 1).padStart(4, '0')}`,
    );

    const unresolvedLimit = PROMETHEUS_ALERT_HOLD_SAMPLING_LIMITS.maxUnresolvedOutput;
    const missingAlerts = Array.from({ length: unresolvedLimit + 3 }, (_, index) =>
      alert({
        group: 'missing',
        alert: `Missing_${String(index).padStart(4, '0')}`,
        line: index + 1,
      }),
    );
    const unresolvedResult = compare([], missingAlerts, [], missingAlerts);
    expect(unresolvedResult.status).toBe('compared');
    expect(unresolvedResult.unresolved).toHaveLength(unresolvedLimit);
    expect(unresolvedResult.totalUnresolved).toBe(unresolvedLimit + 3);
    expect(unresolvedResult.unresolvedTruncated).toBe(true);

    const locationLimit = PROMETHEUS_ALERT_HOLD_SAMPLING_LIMITS.maxLocationsPerEntry;
    const manyDuplicates = Array.from({ length: locationLimit + 4 }, (_, index) =>
      alert({ file: 'rules/dup.yml', line: index + 1 }),
    );
    const dupResult = compare(
      [group()],
      [...manyDuplicates].reverse(),
      [group()],
      [alert({ file: 'rules/dup.yml', line: 1 })],
    );
    expect(dupResult.status).toBe('compared');
    expect(dupResult.unresolved).toHaveLength(1);
    expect(dupResult.unresolved[0]?.previousRuleLocations).toHaveLength(locationLimit);
    expect(dupResult.unresolved[0]?.previousRuleLocations[0]?.line).toBe(1);
    expect(dupResult.unresolved[0]?.locationsTruncated).toBe(true);
  });

  it('rejects malformed inputs, invalid durations, overflow, exact duplicate locations, and oversized collections', () => {
    for (const badDuration of [
      '',
      ' 1m',
      '1m ',
      '-1m',
      '1.5m',
      '10',
      '1s1m',
      '5m1h',
      '10ms1s',
      '1m1m',
      '5mo',
      '10us',
      '300000000y',
      '9999999999999999ms',
    ]) {
      expect(() =>
        calculateEarliestAlertEvaluation({ evaluationInterval: '30s', forDuration: badDuration }),
      ).toThrow('invalid normalized input');
      expect(() =>
        compare([group({ interval: fixed(badDuration) })], [alert()], [group()], [alert()]),
      ).toThrow('invalid normalized input');
    }

    // Group evaluation interval must be strictly positive.
    for (const zeroDuration of ['0', '0s', '0ms', '0m0s']) {
      expect(() =>
        calculateEarliestAlertEvaluation({ evaluationInterval: zeroDuration, forDuration: '1m' }),
      ).toThrow('invalid normalized input');
      expect(() =>
        compare([group({ interval: fixed(zeroDuration) })], [alert()], [group()], [alert()]),
      ).toThrow('invalid normalized input');
      expect(() =>
        compare([group({ interval: omitted })], [alert()], [group()], [alert()], {
          base: { status: 'fixed', duration: zeroDuration },
        }),
      ).toThrow('invalid normalized input');
    }

    // Computed earliestFireOffsetMs exceeding Number.MAX_SAFE_INTEGER is rejected.
    expect(() =>
      calculateEarliestAlertEvaluation({
        evaluationInterval: '4503599627370496ms',
        forDuration: '4503599627370497ms',
      }),
    ).toThrow('invalid normalized input');

    // Conflicting fixed interval and fixed effectiveInterval on the same group declaration.
    expect(() =>
      compare(
        [group({ interval: fixed('30s'), effectiveInterval: fixed('1m') })],
        [alert()],
        [group()],
        [alert()],
      ),
    ).toThrow('invalid normalized input');

    // Exact duplicate declaration at identical location.
    expect(() => compare([group(), group()], [alert()], [group()], [alert()])).toThrow(
      'invalid normalized input',
    );
    expect(() => compare([group()], [alert(), alert()], [group()], [alert()])).toThrow(
      'invalid normalized input',
    );

    // Invalid paths, identifiers, lines, control characters, unexpected keys, and sparse arrays.
    expect(() =>
      compare([group({ file: '/etc/prometheus/rules.yml' })], [alert()], [group()], [alert()]),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare([group({ file: '../escape.yml' })], [alert()], [group()], [alert()]),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare([group({ file: 'rules\\api.yml' })], [alert()], [group()], [alert()]),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare([group({ group: 'bad\ngroup' })], [alert()], [group()], [alert()]),
    ).toThrow('invalid normalized input');
    expect(() => compare([group({ line: 0 })], [alert()], [group()], [alert()])).toThrow(
      'invalid normalized input',
    );

    expect(() =>
      comparePrometheusAlertHoldSampling({
        base: { status: 'omitted', extra: true } as unknown as PrometheusAlertHoldSamplingInventory,
        head: complete([group()], [alert()]),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      comparePrometheusAlertHoldSampling({
        base: { status: 'omitted' },
        head: complete(
          [
            group({
              interval: {
                status: 'omitted',
                duration: '30s',
              } as unknown as PrometheusHoldDurationObservation,
            }),
          ],
          [alert()],
        ),
      }),
    ).toThrow('invalid normalized input');

    const sparseGroups = new Array<PrometheusAlertHoldGroupDeclaration>(1);
    expect(() => compare(sparseGroups, [], [], [])).toThrow('invalid normalized input');

    // Non-plain objects and malformed complete inventory paired with an omitted inventory.
    expect(() =>
      comparePrometheusAlertHoldSampling(
        null as unknown as {
          base: PrometheusAlertHoldSamplingInventory;
          head: PrometheusAlertHoldSamplingInventory;
        },
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      calculateEarliestAlertEvaluation(
        new Date() as unknown as { evaluationInterval: string; forDuration: string },
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      comparePrometheusAlertHoldSampling({
        base: complete([group({ interval: fixed('-5s') })], [alert()]),
        head: { status: 'omitted' },
      }),
    ).toThrow('invalid normalized input');

    // Input collection bounds.
    const tooManyGroups = Array.from(
      { length: PROMETHEUS_ALERT_HOLD_SAMPLING_LIMITS.maxGroups + 1 },
      (_, index) => group({ group: `g-${index}`, line: index + 1 }),
    );
    expect(() => compare(tooManyGroups, [], [], [])).toThrow('invalid normalized input');

    const tooManyAlerts = Array.from(
      { length: PROMETHEUS_ALERT_HOLD_SAMPLING_LIMITS.maxAlerts + 1 },
      (_, index) => alert({ alert: `A_${index}`, line: index + 1 }),
    );
    expect(() => compare([group()], tooManyAlerts, [group()], [])).toThrow(
      'invalid normalized input',
    );
  });
});
