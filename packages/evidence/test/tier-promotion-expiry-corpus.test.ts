import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { reviewCachePromotionLifetime } from '../src/cache-promotion-lifetime.js';

type Label = {
  caseId: string;
  routeId: string;
  key: string;
  code: string;
  sourceDeadlineMs?: number;
  destinationDeadlineMs?: number;
  excessMs?: number;
};
type CorpusCase = {
  id: string;
  kind: 'seeded' | 'clean' | 'mixed';
  routes: unknown[];
  expected: Omit<Label, 'caseId'>[];
};
type Score = {
  truePositives: number;
  falsePositives: number;
  misses: number;
  precision: number;
  recall: number;
};

const corpusPath = new URL(
  '../../../fixtures/evaluation/tier-promotion-expiry-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
  version: number;
  cases: CorpusCase[];
};
const requiredCases = [
  'promotion-before-preservation-boundary',
  'promotion-at-preservation-boundary',
  'promotion-one-ms-after-boundary',
  'inherit-remaining-lifetime',
  'promotion-after-source-expiry',
  'unknown-source-timing',
  'same-key-independent-routes',
];

function labelKey(label: Label): string {
  return JSON.stringify([
    label.caseId,
    label.routeId,
    label.key,
    label.code,
    label.sourceDeadlineMs,
    label.destinationDeadlineMs,
    label.excessMs,
  ]);
}

function score(expected: Label[], actual: Label[]): Score {
  const remaining = [...expected];
  let truePositives = 0;
  let falsePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => labelKey(label) === labelKey(observation));
    if (index < 0) falsePositives++;
    else {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision:
      truePositives + falsePositives === 0 ? 1 : truePositives / (truePositives + falsePositives),
    recall: truePositives + misses === 0 ? 1 : truePositives / (truePositives + misses),
  };
}

function evaluate(cases: CorpusCase[]) {
  const ids = cases.map(({ id }) => id);
  if (
    cases.length === 0 ||
    new Set(ids).size !== ids.length ||
    requiredCases.some((id) => !ids.includes(id))
  ) {
    throw new Error('Empty, missing or duplicate corpus case');
  }
  const expected: Label[] = [];
  const actual: Label[] = [];
  for (const entry of cases) {
    expected.push(...entry.expected.map((label) => ({ ...label, caseId: entry.id })));
    actual.push(
      ...reviewCachePromotionLifetime({ routes: entry.routes }).observations.map(
        ({ routeId, key, code, sourceDeadlineMs, destinationDeadlineMs, excessMs }) => ({
          caseId: entry.id,
          routeId,
          key,
          code,
          ...(sourceDeadlineMs === undefined ? {} : { sourceDeadlineMs }),
          ...(destinationDeadlineMs === undefined ? {} : { destinationDeadlineMs }),
          ...(excessMs === undefined ? {} : { excessMs }),
        }),
      ),
    );
  }
  return score(expected, actual);
}

describe('tier promotion expiry synthetic corpus v1', () => {
  it('replays hand-labeled seeded and clean cases one to one', () => {
    expect(corpus.version).toBe(1);
    expect(new Set(corpus.cases.map(({ kind }) => kind))).toEqual(
      new Set(['seeded', 'clean', 'mixed']),
    );
    const result = evaluate(corpus.cases);
    console.info('Tier promotion expiry corpus score:', JSON.stringify(result));
    expect(result).toEqual({
      truePositives: 8,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('scores a perturbed expected label as one false positive and one miss', () => {
    const changed = structuredClone(corpus.cases);
    changed[0]!.expected[0]!.code = 'freshness-extended';
    expect(evaluate(changed)).toEqual({
      truePositives: 7,
      falsePositives: 1,
      misses: 1,
      precision: 7 / 8,
      recall: 7 / 8,
    });
  });
});
