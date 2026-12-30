import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  PROMETHEUS_ALERT_COLLISIONS_VERSION,
  comparePrometheusAlertCollisions,
  type PrometheusAlertCollisionGroup,
  type PrometheusAlertCollisionInventory,
  type PrometheusAlertCollisionResult,
} from '../src/prometheus-alert-collisions.js';

interface CorpusCase {
  id: string;
  category: 'determinate' | 'unknown';
  expectedOutcome: 'positive' | 'negative' | 'uncertain';
  description: string;
  base: PrometheusAlertCollisionInventory;
  head: PrometheusAlertCollisionInventory;
  expected: PrometheusAlertCollisionResult;
}

interface Corpus {
  version: number;
  description: string;
  cases: CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/alert-identity-corpus-v1/corpus.json', import.meta.url),
);

const REQUIRED_IDS = [
  'identical-names-different-groups',
  'reordered-labels-permutation',
  'unchanged-collision',
  'additional-colliding-source',
  'disambiguating-labels',
  'recording-rule-same-name',
  'dynamic-labels-uncertain',
  'incomplete-inventory-uncertain',
  'omitted-inventory-uncertain',
  'parse-failed-inventory-uncertain',
];

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function collisionKey(group: PrometheusAlertCollisionGroup): string {
  return canonical({
    source: group.source,
    alert: group.alert,
    labels: group.labels,
    declarationCount: group.declarationCount,
    locations: group.locations,
    locationsTruncated: group.locationsTruncated,
  });
}

function scoreCollisionKeys(expected: readonly string[], actual: readonly string[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const key of actual) {
    const index = unmatched.indexOf(key);
    if (index < 0) continue;
    unmatched.splice(index, 1);
    truePositives++;
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = unmatched.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...REQUIRED_IDS].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('Prometheus alert identity collision corpus v1', () => {
  it('replays all cases with exact attribution, determinate precision/recall, and separate unknowns', () => {
    const corpus = loadCorpus();
    const expectedKeys: string[] = [];
    const actualKeys: string[] = [];
    const unknowns: { id: string; reason: string; unavailable: readonly string[] }[] = [];

    for (const item of corpus.cases) {
      const result = comparePrometheusAlertCollisions({ base: item.base, head: item.head });
      expect(result.validatorVersion, item.id).toBe(PROMETHEUS_ALERT_COLLISIONS_VERSION);
      expect(result.evidenceCeiling, item.id).toBe('static_tool');
      expect(result, item.id).toEqual(item.expected);

      if (item.category === 'unknown') {
        expect(result.status, item.id).toBe('uncertain');
        if (result.status === 'uncertain') {
          unknowns.push({
            id: item.id,
            reason: result.reason,
            unavailable: result.unavailable,
          });
        }
        continue;
      }

      expect(result.status, item.id).toBe('compared');
      expect(item.expected.status, item.id).toBe('compared');
      if (result.status === 'compared' && item.expected.status === 'compared') {
        expectedKeys.push(...item.expected.newCollisions.map(collisionKey));
        actualKeys.push(...result.newCollisions.map(collisionKey));
      }
    }

    const metrics = scoreCollisionKeys(expectedKeys, actualKeys);
    console.info('Alert identity corpus determinate scores', {
      ...metrics,
      unknownCount: unknowns.length,
    });
    expect(metrics).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(unknowns).toEqual([
      { id: 'dynamic-labels-uncertain', reason: 'dynamic_labels', unavailable: [] },
      {
        id: 'incomplete-inventory-uncertain',
        reason: 'incomplete_inventory',
        unavailable: ['base'],
      },
      { id: 'omitted-inventory-uncertain', reason: 'incomplete_inventory', unavailable: ['head'] },
      {
        id: 'parse-failed-inventory-uncertain',
        reason: 'incomplete_inventory',
        unavailable: ['base', 'head'],
      },
    ]);
  });

  it('prevents double counting equivalent declaration and label-key permutations', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find(({ id }) => id === 'reordered-labels-permutation')!;
    expect(item.head.status).toBe('complete');
    if (item.head.status !== 'complete') return;

    const reversedHead: PrometheusAlertCollisionInventory = {
      status: 'complete',
      rules: [...item.head.rules].reverse().map((rule) => ({
        ...rule,
        labels: Object.fromEntries(Object.entries(rule.labels).reverse()),
      })),
    };

    const original = comparePrometheusAlertCollisions({ base: item.base, head: item.head });
    const permuted = comparePrometheusAlertCollisions({ base: item.base, head: reversedHead });

    expect(permuted).toEqual(original);
    expect(permuted.status).toBe('compared');
    expect(permuted.newCollisions).toHaveLength(1);
    expect(permuted.totalNewCollisionGroups).toBe(1);
    expect(permuted.newCollisions[0]?.locations).toEqual([
      { group: 'checkout-a', file: 'rules/checkout-a.yml', line: 10 },
      { group: 'checkout-b', file: 'rules/checkout-b.yml', line: 24 },
    ]);
  });

  it('verifies all contributing source locations on multi-declaration collisions', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find(({ id }) => id === 'additional-colliding-source')!;
    const result = comparePrometheusAlertCollisions({ base: item.base, head: item.head });

    expect(result.status).toBe('compared');
    expect(result.newCollisions).toHaveLength(1);
    expect(result.newCollisions[0]?.declarationCount).toBe(3);
    expect(result.newCollisions[0]?.locations).toEqual([
      { group: 'api-v1', file: 'rules/api-v1.yml', line: 5 },
      { group: 'api-v2', file: 'rules/api-v2.yml', line: 14 },
      { group: 'api-v3', file: 'rules/api-v3.yml', line: 30 },
    ]);
  });

  it('fails scoring when a positive is missed or a spurious collision is added', () => {
    const corpus = loadCorpus();
    const determinate = corpus.cases.filter(({ category }) => category === 'determinate');
    const expectedKeys = determinate.flatMap((item) =>
      item.expected.status === 'compared' ? item.expected.newCollisions.map(collisionKey) : [],
    );

    const missedPositive = expectedKeys.slice(1);
    expect(scoreCollisionKeys(expectedKeys, missedPositive)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 1,
      precision: 1,
      recall: 2 / 3,
    });

    const spuriousKey = collisionKey({
      source: 'production',
      alert: 'SpuriousAlert',
      labels: { severity: 'info' },
      declarationCount: 2,
      locations: [
        { group: 'g1', file: 'rules/g1.yml', line: 1 },
        { group: 'g2', file: 'rules/g2.yml', line: 2 },
      ],
      locationsTruncated: false,
    });
    const withSpurious = [...expectedKeys, spuriousKey];
    expect(scoreCollisionKeys(expectedKeys, withSpurious)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 0.75,
      recall: 1,
    });
  });
});
