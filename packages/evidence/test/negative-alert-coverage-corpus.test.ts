import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  comparePrometheusAlertTestPolarity,
  type PrometheusAlertNegativeCoverageChange,
} from '../src/prometheus-alert-test-polarity.js';
import {
  comparePromtoolAlertTestCoverage,
  type ChangedPrometheusAlert,
  type PromtoolAlertTestObservations,
} from '../src/promtool-alert-test-coverage.js';

type CorpusCase = {
  id: string;
  rules: ChangedPrometheusAlert[];
  before: PromtoolAlertTestObservations;
  after: PromtoolAlertTestObservations;
  expected: {
    status: 'compared' | 'unavailable';
    alerts: PrometheusAlertNegativeCoverageChange[];
  };
};

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/negative-alert-coverage-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

function inputs(item: CorpusCase) {
  const side = (revision: string, observations: PromtoolAlertTestObservations) => ({
    changed: { status: 'complete' as const, revision, rules: item.rules },
    observations,
  });
  return { before: side('base', item.before), after: side('head', item.after) };
}

const replays = corpus.cases.map((item) => ({
  id: item.id,
  expected: item.expected,
  actual: comparePrometheusAlertTestPolarity(inputs(item)),
}));

function losses(source: 'expected' | 'actual') {
  return replays.flatMap((replay) =>
    replay[source].alerts
      .filter(({ status }) => status === 'lost')
      .map(({ file, group, alert }) => ({ id: replay.id, file, group, alert })),
  );
}

function score(predictions: ReturnType<typeof losses>) {
  const remaining = losses('expected');
  let truePositives = 0;
  for (const { id, file, group, alert } of predictions) {
    const index = remaining.findIndex(
      (label) =>
        label.id === id && label.file === file && label.group === group && label.alert === alert,
    );
    if (index !== -1) {
      remaining.splice(index, 1);
      truePositives++;
    }
  }
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives: predictions.length - truePositives,
    misses,
    precision: truePositives / predictions.length,
    recall: truePositives / (truePositives + misses),
  };
}

describe('negative alert coverage corpus v1', () => {
  it('includes every labeled PR exactly once', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'base-unavailable',
      'head-unavailable',
      'last-negative-failed',
      'last-negative-removed',
      'negative-restored',
      'one-of-two-removed',
    ]);
  });

  it('preserves passing firing coverage across the loss and restores the original negative', () => {
    const seeded = corpus.cases.find(({ id }) => id === 'last-negative-removed')!;
    const restored = corpus.cases.find(({ id }) => id === 'negative-restored')!;
    const { before, after } = inputs(seeded);
    expect(restored.before).toEqual(seeded.before);
    const primary = (side: typeof before) =>
      comparePromtoolAlertTestCoverage(side).alerts.find(
        ({ file, group, alert }) =>
          file === 'rules/api.yml' && group === 'primary' && alert === 'HighLatency',
      );
    const covered = { passingFiring: ['slow-request'], passingNoAlert: ['fast-request'] };
    expect(primary(before)).toMatchObject(covered);
    expect(primary(after)).toMatchObject({ passingFiring: ['slow-request'], passingNoAlert: [] });
    expect(primary(inputs(restored).after)).toMatchObject(covered);
  });

  it.each(replays)(
    '$id matches the comparison status and exact case evidence',
    ({ actual, expected }) => {
      expect(actual.evidenceCeiling).toBe('static_tool');
      expect(actual.status).toBe(expected.status);
      expect(actual.alerts).toEqual(expected.alerts);
    },
  );

  it('accounts for retained and unavailable alerts independently of the loss score', () => {
    const alerts = replays.flatMap(({ actual }) => actual.alerts);
    expect(alerts.filter(({ status }) => status === 'retained')).toHaveLength(5);
    expect(alerts.filter(({ status }) => status === 'unavailable')).toHaveLength(1);
    expect(
      replays.filter(({ actual }) => actual.status === 'unavailable').map(({ id }) => id),
    ).toEqual(['base-unavailable']);
  });

  it('scores only lost alerts one to one within each PR', () => {
    const predictions = losses('actual');
    expect(score(predictions)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(score([...predictions, predictions[0]!])).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 0,
      precision: 2 / 3,
      recall: 1,
    });
  });

  it.each([
    { group: 'canary' },
    { file: 'rules/worker.yml' },
    { alert: 'HighErrors' },
    { id: 'negative-restored' },
  ])('counts a loss assigned to %o as both an extra and a miss', (change) => {
    const misplaced = losses('actual').map((loss) =>
      loss.id === 'last-negative-removed' ? { ...loss, ...change } : loss,
    );
    expect(score(misplaced)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
