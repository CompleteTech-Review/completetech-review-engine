import { describe, expect, it } from 'vitest';
import {
  PROMETHEUS_ALERT_LOOKBACK_SAMPLES_VERSION,
  analyzePrometheusAlertLookbackSamples,
  type PrometheusAlertLookbackInventory,
  type PrometheusAlertLookbackRule,
  type PrometheusAlertLookbackSelector,
  type PrometheusDurationObservation,
  type PrometheusScrapeScheduleObservation,
} from '../src/prometheus-alert-lookback-samples.js';

const fixed = (duration: string): PrometheusDurationObservation => ({
  status: 'fixed',
  duration,
});
const unknown: PrometheusDurationObservation = { status: 'unknown' };

const schedule = (
  overrides: Partial<PrometheusScrapeScheduleObservation> = {},
): PrometheusScrapeScheduleObservation => ({
  job: 'api',
  interval: fixed('30s'),
  alignment: fixed('0s'),
  ...overrides,
});

const selector = (
  overrides: Partial<PrometheusAlertLookbackSelector> = {},
): PrometheusAlertLookbackSelector => ({
  selectorId: 'errors',
  job: 'api',
  operation: 'rate',
  minSamples: 2,
  lookback: fixed('2m'),
  evaluationOffset: fixed('0s'),
  ...overrides,
});

const rule = (
  overrides: Partial<PrometheusAlertLookbackRule> = {},
): PrometheusAlertLookbackRule => ({
  ruleset: 'production',
  group: 'api-alerts',
  alert: 'HighErrorRate',
  file: 'rules/api.yml',
  line: 10,
  selectors: [selector()],
  ...overrides,
});

const complete = (
  scrapeSchedules: readonly PrometheusScrapeScheduleObservation[],
  rules: readonly PrometheusAlertLookbackRule[],
): PrometheusAlertLookbackInventory => ({
  status: 'complete',
  scrapeSchedules,
  rules,
});

describe('offline Prometheus alert lookback sample analysis', () => {
  it('flags a scrape interval increase that makes a selector window impossible', () => {
    const result = analyzePrometheusAlertLookbackSamples({
      base: complete(
        [schedule({ interval: fixed('15s') })],
        [rule({ selectors: [selector({ lookback: fixed('1m') })] })],
      ),
      head: complete(
        [schedule({ interval: fixed('60s') })],
        [rule({ selectors: [selector({ lookback: fixed('1m') })] })],
      ),
    });

    expect(result).toEqual({
      validatorVersion: PROMETHEUS_ALERT_LOOKBACK_SAMPLES_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'analyzed',
      impossible: [
        {
          ruleset: 'production',
          group: 'api-alerts',
          alert: 'HighErrorRate',
          selectorId: 'errors',
          job: 'api',
          operation: 'rate',
          minSamples: 2,
          classification: 'impossible',
          meetsMinimum: false,
          trigger: 'scrape-interval-increased',
          previous: {
            lookbackMs: 60_000,
            intervalMs: 15_000,
            minPossibleSamples: 4,
            maxPossibleSamples: 4,
            exactSamples: 4,
          },
          current: {
            lookbackMs: 60_000,
            intervalMs: 60_000,
            minPossibleSamples: 1,
            maxPossibleSamples: 1,
            exactSamples: 1,
          },
          previousLocations: [{ file: 'rules/api.yml', line: 10 }],
          currentLocations: [{ file: 'rules/api.yml', line: 10 }],
          alertFired: 'not_evaluated',
          policyDecision: 'not_evaluated',
        },
      ],
      alignmentDependent: [],
      unresolved: [],
    });
  });

  it('flags a shortened lookback and combined interval+lookback changes', () => {
    const result = analyzePrometheusAlertLookbackSamples({
      base: complete(
        [
          schedule({ job: 'api', interval: fixed('30s') }),
          schedule({ job: 'worker', interval: fixed('15s') }),
        ],
        [
          rule({
            alert: 'Shortened',
            selectors: [selector({ job: 'api', lookback: fixed('2m') })],
          }),
          rule({
            alert: 'BothChanged',
            selectors: [selector({ job: 'worker', selectorId: 'jobs', lookback: fixed('1m') })],
          }),
        ],
      ),
      head: complete(
        [
          schedule({ job: 'api', interval: fixed('30s') }),
          schedule({ job: 'worker', interval: fixed('30s') }),
        ],
        [
          rule({
            alert: 'Shortened',
            selectors: [selector({ job: 'api', lookback: fixed('30s') })],
          }),
          rule({
            alert: 'BothChanged',
            selectors: [selector({ job: 'worker', selectorId: 'jobs', lookback: fixed('30s') })],
          }),
        ],
      ),
    });

    expect(result.status).toBe('analyzed');
    expect(result.alignmentDependent).toEqual([]);
    expect(result.unresolved).toEqual([]);
    expect(result.impossible.map((item) => ({ alert: item.alert, trigger: item.trigger }))).toEqual(
      [
        { alert: 'BothChanged', trigger: 'both' },
        { alert: 'Shortened', trigger: 'lookback-shortened' },
      ],
    );
  });

  it('treats exact left-open right-closed boundaries accurately', () => {
    const result = analyzePrometheusAlertLookbackSamples({
      base: complete(
        [schedule({ interval: fixed('30s'), alignment: fixed('0s') })],
        [
          rule({
            alert: 'ExactTwoSamples',
            selectors: [selector({ lookback: fixed('60s'), minSamples: 2 })],
          }),
          rule({
            alert: 'ExactOneSample',
            selectors: [selector({ lookback: fixed('30s'), minSamples: 2 })],
          }),
        ],
      ),
      head: complete(
        [schedule({ interval: fixed('30s'), alignment: fixed('0s') })],
        [
          rule({
            alert: 'ExactTwoSamples',
            selectors: [selector({ lookback: fixed('1m'), minSamples: 2 })],
          }),
          rule({
            alert: 'ExactOneSample',
            selectors: [selector({ lookback: fixed('30s'), minSamples: 2 })],
          }),
        ],
      ),
    });

    expect(result.status).toBe('analyzed');
    expect(result.alignmentDependent).toEqual([]);
    expect(result.unresolved).toEqual([]);
    expect(result.impossible).toHaveLength(1);
    expect(result.impossible[0]?.alert).toBe('ExactOneSample');
    expect(result.impossible[0]?.current).toEqual({
      lookbackMs: 30_000,
      intervalMs: 30_000,
      minPossibleSamples: 1,
      maxPossibleSamples: 1,
      exactSamples: 1,
    });
  });

  it('separates alignment-dependent windows from impossible windows using exact range math', () => {
    const base = complete(
      [schedule({ interval: fixed('30s'), alignment: fixed('0s') })],
      [
        rule({
          alert: 'FailsAtAlignment',
          selectors: [selector({ lookback: fixed('2m'), evaluationOffset: fixed('0s') })],
        }),
        rule({
          alert: 'LeftOpenExcludesBoundary',
          selectors: [selector({ lookback: fixed('2m'), evaluationOffset: fixed('15s') })],
        }),
        rule({
          alert: 'PassesAtAlignment',
          selectors: [selector({ lookback: fixed('2m'), evaluationOffset: fixed('0s') })],
        }),
      ],
    );

    const head = complete(
      [
        schedule({ job: 'api', interval: fixed('30s'), alignment: fixed('0s') }),
        schedule({ job: 'shifted', interval: fixed('30s'), alignment: fixed('10s') }),
      ],
      [
        rule({
          alert: 'FailsAtAlignment',
          selectors: [
            selector({ job: 'shifted', lookback: fixed('45s'), evaluationOffset: fixed('0s') }),
          ],
        }),
        rule({
          alert: 'LeftOpenExcludesBoundary',
          // (-30s, 15s] with scrapes at ..., -30s, 0s, 30s, ... excludes -30s and contains only 0s.
          selectors: [
            selector({ job: 'api', lookback: fixed('45s'), evaluationOffset: fixed('15s') }),
          ],
        }),
        rule({
          alert: 'PassesAtAlignment',
          // (-45s, 0s] with scrapes at ..., -60s, -30s, 0s, ... contains -30s and 0s.
          selectors: [
            selector({ job: 'api', lookback: fixed('45s'), evaluationOffset: fixed('0s') }),
          ],
        }),
      ],
    );

    const result = analyzePrometheusAlertLookbackSamples({ base, head });
    expect(result.status).toBe('analyzed');
    expect(result.impossible).toEqual([]);
    expect(result.unresolved).toEqual([]);
    expect(
      result.alignmentDependent.map((item) => ({
        alert: item.alert,
        meetsMinimum: item.meetsMinimum,
        exactSamples: item.current.exactSamples,
        minPossibleSamples: item.current.minPossibleSamples,
        maxPossibleSamples: item.current.maxPossibleSamples,
      })),
    ).toEqual([
      {
        alert: 'FailsAtAlignment',
        meetsMinimum: false,
        exactSamples: 1,
        minPossibleSamples: 1,
        maxPossibleSamples: 2,
      },
      {
        alert: 'LeftOpenExcludesBoundary',
        meetsMinimum: false,
        exactSamples: 1,
        minPossibleSamples: 1,
        maxPossibleSamples: 2,
      },
      {
        alert: 'PassesAtAlignment',
        meetsMinimum: true,
        exactSamples: 2,
        minPossibleSamples: 1,
        maxPossibleSamples: 2,
      },
    ]);
  });

  it('evaluates two selectors in one rule independently', () => {
    const result = analyzePrometheusAlertLookbackSamples({
      base: complete(
        [schedule({ interval: fixed('15s') })],
        [
          rule({
            selectors: [
              selector({ selectorId: 'errors', lookback: fixed('1m') }),
              selector({ selectorId: 'requests', lookback: fixed('5m') }),
            ],
          }),
        ],
      ),
      head: complete(
        [schedule({ interval: fixed('60s') })],
        [
          rule({
            selectors: [
              selector({ selectorId: 'errors', lookback: fixed('1m') }),
              selector({ selectorId: 'requests', lookback: fixed('5m') }),
            ],
          }),
        ],
      ),
    });

    expect(result.status).toBe('analyzed');
    expect(result.alignmentDependent).toEqual([]);
    expect(result.unresolved).toEqual([]);
    expect(result.impossible.map((item) => item.selectorId)).toEqual(['errors']);
  });

  it('does not flag selectors when an unrelated job scrape interval increases', () => {
    const result = analyzePrometheusAlertLookbackSamples({
      base: complete(
        [
          schedule({ job: 'api', interval: fixed('15s') }),
          schedule({ job: 'batch', interval: fixed('15s') }),
        ],
        [rule({ selectors: [selector({ job: 'api', lookback: fixed('1m') })] })],
      ),
      head: complete(
        [
          schedule({ job: 'api', interval: fixed('15s') }),
          schedule({ job: 'batch', interval: fixed('5m') }),
        ],
        [rule({ selectors: [selector({ job: 'api', lookback: fixed('1m') })] })],
      ),
    });

    expect(result).toEqual({
      validatorVersion: PROMETHEUS_ALERT_LOOKBACK_SAMPLES_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'analyzed',
      impossible: [],
      alignmentDependent: [],
      unresolved: [],
    });
  });

  it('reports unknown, missing, and ambiguous schedules as inconclusive', () => {
    const rules = [
      rule({
        alert: 'MissingJob',
        selectors: [selector({ job: 'unknown-job', lookback: fixed('45s') })],
      }),
      rule({
        alert: 'UnknownInterval',
        selectors: [selector({ job: 'slow', lookback: fixed('45s') })],
      }),
      rule({ alert: 'UnknownLookback', selectors: [selector({ job: 'api', lookback: unknown })] }),
      rule({
        alert: 'UnknownAlignment',
        selectors: [selector({ job: 'unaligned', lookback: fixed('45s') })],
      }),
      rule({
        alert: 'UnknownEvalOffset',
        selectors: [selector({ job: 'api', lookback: fixed('45s'), evaluationOffset: unknown })],
      }),
      rule({
        alert: 'AmbiguousSchedule',
        selectors: [selector({ job: 'dup', lookback: fixed('45s') })],
      }),
    ];

    const base = complete([schedule({ job: 'api', interval: fixed('30s') })], rules);

    const head = complete(
      [
        schedule({ job: 'api', interval: fixed('30s'), alignment: fixed('0s') }),
        schedule({ job: 'slow', interval: unknown, alignment: fixed('0s') }),
        schedule({ job: 'unaligned', interval: fixed('30s'), alignment: unknown }),
        schedule({ job: 'dup', interval: fixed('15s'), alignment: fixed('0s') }),
        schedule({ job: 'dup', interval: fixed('60s'), alignment: fixed('0s') }),
      ],
      rules,
    );

    const result = analyzePrometheusAlertLookbackSamples({ base, head });
    expect(result.status).toBe('analyzed');
    expect(result.impossible).toEqual([]);
    expect(result.alignmentDependent).toEqual([]);
    expect(result.unresolved.map((item) => ({ alert: item.alert, reason: item.reason }))).toEqual([
      { alert: 'AmbiguousSchedule', reason: 'ambiguous-scrape-schedule' },
      { alert: 'MissingJob', reason: 'missing-scrape-schedule' },
      { alert: 'UnknownAlignment', reason: 'unknown-alignment' },
      { alert: 'UnknownEvalOffset', reason: 'unknown-evaluation-offset' },
      { alert: 'UnknownInterval', reason: 'unknown-scrape-interval' },
      { alert: 'UnknownLookback', reason: 'unknown-lookback' },
    ]);
  });

  it('returns incomplete when either inventory is omitted or parse_failed', () => {
    const head = complete([schedule()], [rule()]);
    expect(analyzePrometheusAlertLookbackSamples({ base: { status: 'omitted' }, head })).toEqual({
      validatorVersion: PROMETHEUS_ALERT_LOOKBACK_SAMPLES_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable: ['base'],
      impossible: [],
      alignmentDependent: [],
      unresolved: [],
    });

    expect(
      analyzePrometheusAlertLookbackSamples({
        base: { status: 'parse_failed' },
        head: { status: 'omitted' },
      }),
    ).toEqual({
      validatorVersion: PROMETHEUS_ALERT_LOOKBACK_SAMPLES_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable: ['base', 'head'],
      impossible: [],
      alignmentDependent: [],
      unresolved: [],
    });
  });

  it('is deterministic under reordering and rejects invalid inputs', () => {
    const sA = schedule({ job: 'alpha', interval: fixed('60s') });
    const sB = schedule({ job: 'beta', interval: fixed('60s') });
    const rA = rule({
      alert: 'AlphaAlert',
      selectors: [selector({ job: 'alpha', lookback: fixed('1m') })],
    });
    const rB = rule({
      alert: 'BetaAlert',
      selectors: [selector({ job: 'beta', lookback: fixed('1m') })],
    });

    const first = analyzePrometheusAlertLookbackSamples({
      base: complete(
        [
          schedule({ job: 'alpha', interval: fixed('15s') }),
          schedule({ job: 'beta', interval: fixed('15s') }),
        ],
        [rA, rB],
      ),
      head: complete([sA, sB], [rA, rB]),
    });
    const second = analyzePrometheusAlertLookbackSamples({
      base: complete(
        [
          schedule({ job: 'beta', interval: fixed('15s') }),
          schedule({ job: 'alpha', interval: fixed('15s') }),
        ],
        [rB, rA],
      ),
      head: complete([sB, sA], [rB, rA]),
    });
    expect(first).toEqual(second);

    for (const badDuration of ['-1m', '1.5s', '1s1m', '1m1m', '5mo', ' 1m', '', '300000000y']) {
      expect(() =>
        analyzePrometheusAlertLookbackSamples({
          base: complete([schedule({ interval: fixed(badDuration) })], [rule()]),
          head: complete([schedule()], [rule()]),
        }),
      ).toThrow('invalid normalized input');
    }

    expect(() =>
      analyzePrometheusAlertLookbackSamples({
        base: complete([schedule({ interval: fixed('0s') })], [rule()]),
        head: complete([schedule()], [rule()]),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      analyzePrometheusAlertLookbackSamples({
        base: complete([schedule()], [rule({ selectors: [selector({ minSamples: 0 })] })]),
        head: complete([schedule()], [rule()]),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      analyzePrometheusAlertLookbackSamples({
        base: complete([schedule()], [rule({ file: '/abs/path.yml' })]),
        head: complete([schedule()], [rule()]),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      analyzePrometheusAlertLookbackSamples({
        base: complete(
          [schedule()],
          [
            rule({
              selectors: [selector({ selectorId: 'dup' }), selector({ selectorId: 'dup' })],
            }),
          ],
        ),
        head: complete([schedule()], [rule()]),
      }),
    ).toThrow('invalid normalized input');
  });
});
