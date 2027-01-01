import { describe, expect, it } from 'vitest';
import {
  PROMETHEUS_RECORDING_FRESHNESS_FIT_VERSION,
  comparePrometheusRecordingFreshnessFit,
  type PrometheusRecordingConsumerDeclaration,
  type PrometheusRecordingDependency,
  type PrometheusRecordingFreshnessInventory,
  type PrometheusRecordingProducerDeclaration,
} from '../src/prometheus-recording-freshness-fit.js';

const fixed = (duration: string): { readonly status: 'fixed'; readonly duration: string } => ({
  status: 'fixed',
  duration,
});

const producer = (
  overrides: Partial<PrometheusRecordingProducerDeclaration> = {},
): PrometheusRecordingProducerDeclaration => ({
  ruleset: 'prod',
  group: 'api-recording',
  series: 'http_requests:rate5m',
  file: 'rules/recording.yml',
  line: 10,
  interval: fixed('30s'),
  ...overrides,
});

const consumer = (
  overrides: Partial<PrometheusRecordingConsumerDeclaration> = {},
): PrometheusRecordingConsumerDeclaration => ({
  ruleset: 'prod',
  group: 'api-alerts',
  rule: 'HighErrorRate',
  queryId: 'expr-1',
  file: 'rules/alerts.yml',
  line: 25,
  lookbackWindow: fixed('1m'),
  ...overrides,
});

const dep = (
  p: Pick<PrometheusRecordingProducerDeclaration, 'ruleset' | 'group' | 'series'>,
  c: Pick<PrometheusRecordingConsumerDeclaration, 'ruleset' | 'group' | 'rule' | 'queryId'>,
): PrometheusRecordingDependency => ({
  producer: { ruleset: p.ruleset, group: p.group, series: p.series },
  consumer: { ruleset: c.ruleset, group: c.group, rule: c.rule, queryId: c.queryId },
});

const complete = (
  producers: readonly PrometheusRecordingProducerDeclaration[],
  consumers: readonly PrometheusRecordingConsumerDeclaration[],
  dependencies: readonly PrometheusRecordingDependency[],
  globalDefaultInterval?:
    { readonly status: 'fixed'; readonly duration: string } | { readonly status: 'unknown' },
): PrometheusRecordingFreshnessInventory => ({
  status: 'complete',
  producers,
  consumers,
  dependencies,
  ...(globalDefaultInterval ? { globalDefaultInterval } : {}),
});

describe('offline Prometheus recording freshness fit comparison', () => {
  it('reports newly introduced gaps when producer interval strictly exceeds consumer window', () => {
    const baseProd = producer({ interval: fixed('30s') });
    const headProd = producer({ interval: fixed('2m'), file: 'rules/recording.yml', line: 12 });
    const cons = consumer({ lookbackWindow: fixed('90s'), file: 'rules/alerts.yml', line: 28 });

    const result = comparePrometheusRecordingFreshnessFit({
      base: complete([baseProd], [cons], [dep(baseProd, cons)]),
      head: complete([headProd], [cons], [dep(headProd, cons)]),
    });

    expect(result).toEqual({
      validatorVersion: PROMETHEUS_RECORDING_FRESHNESS_FIT_VERSION,
      evidenceCeiling: 'static_tool',
      findingNature: 'static_configuration_risk',
      status: 'compared',
      introducedGaps: [
        {
          producer: { ruleset: 'prod', group: 'api-recording', series: 'http_requests:rate5m' },
          consumer: {
            ruleset: 'prod',
            group: 'api-alerts',
            rule: 'HighErrorRate',
            queryId: 'expr-1',
          },
          producerLocation: { file: 'rules/recording.yml', line: 12 },
          consumerLocation: { file: 'rules/alerts.yml', line: 28 },
          producerInterval: '2m',
          producerIntervalMs: 120_000,
          consumerWindow: '90s',
          consumerWindowMs: 90_000,
          excessMs: 30_000,
          previousStatus: 'within_window',
          riskKind: 'static_configuration_risk',
        },
      ],
      boundaryEqual: [],
      inconclusive: [],
    });
  });

  it('treats equivalent duration units as equal and separates equality from gaps', () => {
    const p1 = producer({ interval: fixed('1m30s') });
    const c1 = consumer({ lookbackWindow: fixed('90s') });
    const p2 = producer({ series: 'http_errors:rate5m', interval: fixed('2m'), line: 20 });
    const c2 = consumer({
      rule: 'ErrorBurst',
      queryId: 'expr-2',
      lookbackWindow: fixed('120000ms'),
      line: 40,
    });

    const result = comparePrometheusRecordingFreshnessFit({
      base: complete([p1, p2], [c1, c2], [dep(p1, c1), dep(p2, c2)]),
      head: complete([p1, p2], [c1, c2], [dep(p1, c1), dep(p2, c2)]),
    });

    expect(result.status).toBe('compared');
    expect(result.introducedGaps).toEqual([]);
    expect(result.inconclusive).toEqual([]);
    expect(result.boundaryEqual).toHaveLength(2);
    expect(result.boundaryEqual[0]).toMatchObject({
      producer: { series: 'http_errors:rate5m' },
      producerInterval: '2m',
      producerIntervalMs: 120_000,
      consumerWindow: '120000ms',
      consumerWindowMs: 120_000,
      previousStatus: 'boundary_equal',
    });
    expect(result.boundaryEqual[1]).toMatchObject({
      producer: { series: 'http_requests:rate5m' },
      producerInterval: '1m30s',
      producerIntervalMs: 90_000,
      consumerWindow: '90s',
      consumerWindowMs: 90_000,
      previousStatus: 'boundary_equal',
    });
  });

  it('evaluates multiple consumers independently when a group interval is edited', () => {
    const baseProd = producer({ interval: fixed('30s') });
    const headProd = producer({ interval: fixed('1m'), file: 'rules/recording.yml', line: 10 });
    const fastConsumer = consumer({
      rule: 'FastAlert',
      queryId: 'q-fast',
      lookbackWindow: fixed('45s'),
      file: 'rules/fast.yml',
      line: 14,
    });
    const equalConsumer = consumer({
      rule: 'EqualAlert',
      queryId: 'q-equal',
      lookbackWindow: fixed('60s'),
      file: 'rules/equal.yml',
      line: 22,
    });
    const safeConsumer = consumer({
      rule: 'SlowAlert',
      queryId: 'q-slow',
      lookbackWindow: fixed('5m'),
      file: 'rules/slow.yml',
      line: 30,
    });

    const consumers = [fastConsumer, equalConsumer, safeConsumer];
    const dependencies = consumers.map((c) => dep(baseProd, c));

    const result = comparePrometheusRecordingFreshnessFit({
      base: complete([baseProd], consumers, dependencies),
      head: complete([headProd], consumers, dependencies),
    });

    expect(result.status).toBe('compared');
    expect(result.introducedGaps).toHaveLength(1);
    expect(result.introducedGaps[0]).toMatchObject({
      consumer: { rule: 'FastAlert', queryId: 'q-fast' },
      producerLocation: { file: 'rules/recording.yml', line: 10 },
      consumerLocation: { file: 'rules/fast.yml', line: 14 },
      producerIntervalMs: 60_000,
      consumerWindowMs: 45_000,
      excessMs: 15_000,
      previousStatus: 'within_window',
    });
    expect(result.boundaryEqual).toHaveLength(1);
    expect(result.boundaryEqual[0]).toMatchObject({
      consumer: { rule: 'EqualAlert', queryId: 'q-equal' },
      previousStatus: 'within_window',
    });
    expect(result.inconclusive).toEqual([]);
  });

  it('does not re-report pre-existing gaps or unaffected rules', () => {
    const preGapBase = producer({ series: 'pre_existing:rate', interval: fixed('2m') });
    const preGapHead = producer({ series: 'pre_existing:rate', interval: fixed('3m') });
    const preGapConsumer = consumer({
      rule: 'PreExisting',
      queryId: 'q-pre',
      lookbackWindow: fixed('1m'),
    });

    const safeProd = producer({ series: 'healthy:rate', interval: fixed('15s') });
    const safeConsumer = consumer({
      rule: 'Healthy',
      queryId: 'q-ok',
      lookbackWindow: fixed('1m'),
    });

    const result = comparePrometheusRecordingFreshnessFit({
      base: complete(
        [preGapBase, safeProd],
        [preGapConsumer, safeConsumer],
        [dep(preGapBase, preGapConsumer), dep(safeProd, safeConsumer)],
      ),
      head: complete(
        [preGapHead, safeProd],
        [preGapConsumer, safeConsumer],
        [dep(preGapHead, preGapConsumer), dep(safeProd, safeConsumer)],
      ),
    });

    expect(result).toMatchObject({
      status: 'compared',
      introducedGaps: [],
      boundaryEqual: [],
      inconclusive: [],
    });
  });

  it('resolves omitted producer intervals using effectiveInterval or globalDefaultInterval', () => {
    const pGlobal = producer({
      series: 'global_inherited:rate',
      interval: { status: 'omitted' },
      line: 5,
    });
    const pEffective = producer({
      series: 'effective_override:rate',
      interval: { status: 'omitted' },
      effectiveInterval: fixed('15s'),
      line: 8,
    });
    const cGlobal = consumer({
      rule: 'GlobalConsumer',
      queryId: 'q-global',
      lookbackWindow: fixed('30s'),
      line: 11,
    });
    const cEffective = consumer({
      rule: 'EffectiveConsumer',
      queryId: 'q-effective',
      lookbackWindow: fixed('30s'),
      line: 14,
    });

    const result = comparePrometheusRecordingFreshnessFit({
      base: complete(
        [pGlobal, pEffective],
        [cGlobal, cEffective],
        [dep(pGlobal, cGlobal), dep(pEffective, cEffective)],
        fixed('20s'),
      ),
      head: complete(
        [pGlobal, pEffective],
        [cGlobal, cEffective],
        [dep(pGlobal, cGlobal), dep(pEffective, cEffective)],
        fixed('1m'),
      ),
    });

    expect(result.status).toBe('compared');
    expect(result.introducedGaps).toHaveLength(1);
    expect(result.introducedGaps[0]).toMatchObject({
      producer: { series: 'global_inherited:rate' },
      producerInterval: '1m',
      producerIntervalMs: 60_000,
      consumerWindow: '30s',
      consumerWindowMs: 30_000,
      excessMs: 30_000,
    });
    expect(result.boundaryEqual).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('leaves ambiguous producers, unknown timing, and missing endpoints inconclusive', () => {
    const ambA = producer({
      series: 'dup:rate',
      file: 'rules/a.yml',
      line: 3,
      interval: fixed('2m'),
    });
    const ambB = producer({
      series: 'dup:rate',
      file: 'rules/b.yml',
      line: 7,
      interval: fixed('10s'),
    });
    const cAmb = consumer({ rule: 'AmbAlert', queryId: 'q-amb', lookbackWindow: fixed('30s') });

    const unkProd = producer({ series: 'unk:rate', interval: { status: 'unknown' } });
    const cUnkProd = consumer({ rule: 'UnkProd', queryId: 'q-up', lookbackWindow: fixed('30s') });

    const okProd = producer({ series: 'ok:rate', interval: fixed('1m') });
    const cUnkWin = consumer({
      rule: 'UnkWin',
      queryId: 'q-uw',
      lookbackWindow: { status: 'omitted' },
    });

    const cMissingProd = consumer({
      rule: 'NoProd',
      queryId: 'q-mp',
      lookbackWindow: fixed('30s'),
    });
    const ghostProd = { ruleset: 'prod', group: 'api-recording', series: 'missing:rate' };

    const result = comparePrometheusRecordingFreshnessFit({
      base: complete([], [], []),
      head: complete(
        [ambA, ambB, unkProd, okProd],
        [cAmb, cUnkProd, cUnkWin, cMissingProd],
        [
          dep(ambA, cAmb),
          dep(unkProd, cUnkProd),
          dep(okProd, cUnkWin),
          dep(ghostProd, cMissingProd),
        ],
      ),
    });

    expect(result.status).toBe('compared');
    expect(result.introducedGaps).toEqual([]);
    expect(
      result.inconclusive.map((entry) => ({ series: entry.producer.series, reason: entry.reason })),
    ).toEqual([
      { series: 'dup:rate', reason: 'ambiguous-producer' },
      { series: 'missing:rate', reason: 'missing-producer' },
      { series: 'ok:rate', reason: 'unknown-consumer-window' },
      { series: 'unk:rate', reason: 'unknown-producer-interval' },
    ]);
    const ambEntry = result.inconclusive.find((entry) => entry.reason === 'ambiguous-producer');
    expect(ambEntry?.producerLocations).toEqual([
      { file: 'rules/a.yml', line: 3 },
      { file: 'rules/b.yml', line: 7 },
    ]);
  });

  it('leaves a head gap inconclusive when the baseline comparison was inconclusive', () => {
    const baseProd = producer({ interval: { status: 'unknown' } });
    const headProd = producer({ interval: fixed('2m') });
    const cons = consumer({ lookbackWindow: fixed('30s') });

    const result = comparePrometheusRecordingFreshnessFit({
      base: complete([baseProd], [cons], [dep(baseProd, cons)]),
      head: complete([headProd], [cons], [dep(headProd, cons)]),
    });

    expect(result.status).toBe('compared');
    expect(result.introducedGaps).toEqual([]);
    expect(result.inconclusive).toEqual([
      {
        producer: { ruleset: 'prod', group: 'api-recording', series: 'http_requests:rate5m' },
        consumer: {
          ruleset: 'prod',
          group: 'api-alerts',
          rule: 'HighErrorRate',
          queryId: 'expr-1',
        },
        reason: 'inconclusive-baseline',
        producerLocations: [{ file: 'rules/recording.yml', line: 10 }],
        consumerLocations: [{ file: 'rules/alerts.yml', line: 25 }],
        producerInterval: '2m',
        producerIntervalMs: 120_000,
        consumerWindow: '30s',
        consumerWindowMs: 30_000,
      },
    ]);
  });

  it('reports newly introduced gaps for dependencies added only in head', () => {
    const p = producer({ interval: fixed('5m') });
    const c = consumer({ lookbackWindow: fixed('1m') });

    const result = comparePrometheusRecordingFreshnessFit({
      base: complete([p], [], []),
      head: complete([p], [c], [dep(p, c)]),
    });

    expect(result.status).toBe('compared');
    expect(result.introducedGaps).toHaveLength(1);
    expect(result.introducedGaps[0]).toMatchObject({
      previousStatus: 'new_dependency',
      producerInterval: '5m',
      producerIntervalMs: 300_000,
      consumerWindow: '1m',
      consumerWindowMs: 60_000,
      excessMs: 240_000,
    });
  });

  it('returns incomplete without gaps when either inventory is missing or failed to parse', () => {
    const p = producer({ interval: fixed('5m') });
    const c = consumer({ lookbackWindow: fixed('1m') });

    expect(
      comparePrometheusRecordingFreshnessFit({
        base: { status: 'omitted' },
        head: complete([p], [c], [dep(p, c)]),
      }),
    ).toEqual({
      validatorVersion: PROMETHEUS_RECORDING_FRESHNESS_FIT_VERSION,
      evidenceCeiling: 'static_tool',
      findingNature: 'static_configuration_risk',
      status: 'incomplete',
      unavailable: ['base'],
      introducedGaps: [],
      boundaryEqual: [],
      inconclusive: [],
    });

    expect(
      comparePrometheusRecordingFreshnessFit({
        base: { status: 'omitted' },
        head: { status: 'parse_failed' },
      }),
    ).toMatchObject({
      status: 'incomplete',
      unavailable: ['base', 'head'],
      introducedGaps: [],
    });
  });

  it('is deterministic across input order and rejects invalid or duplicate normalized inputs', () => {
    const pA = producer({ series: 'alpha:rate', interval: fixed('2m'), line: 10 });
    const pB = producer({ series: 'beta:rate', interval: fixed('2m'), line: 20 });
    const cA = consumer({ rule: 'Alpha', queryId: 'q-a', lookbackWindow: fixed('1m'), line: 11 });
    const cB = consumer({ rule: 'Beta', queryId: 'q-b', lookbackWindow: fixed('2m'), line: 21 });

    const r1 = comparePrometheusRecordingFreshnessFit({
      base: complete([], [], []),
      head: complete([pA, pB], [cA, cB], [dep(pA, cA), dep(pB, cB)]),
    });
    const r2 = comparePrometheusRecordingFreshnessFit({
      base: complete([], [], []),
      head: complete([pB, pA], [cB, cA], [dep(pB, cB), dep(pA, cA)]),
    });
    expect(r1).toEqual(r2);

    expect(() =>
      comparePrometheusRecordingFreshnessFit({
        base: complete([pA, pA], [], []),
        head: complete([], [], []),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      comparePrometheusRecordingFreshnessFit({
        base: complete([producer({ interval: fixed('30sec') })], [], []),
        head: complete([], [], []),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      comparePrometheusRecordingFreshnessFit({
        base: complete([producer({ file: '../escape.yml' })], [], []),
        head: complete([], [], []),
      }),
    ).toThrow('invalid normalized input');
  });
});
