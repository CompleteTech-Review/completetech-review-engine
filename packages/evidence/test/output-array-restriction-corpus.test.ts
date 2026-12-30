import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareModelArrayItemBounds } from '../src/model-array-item-bounds.js';
import { compareModelArrayUniqueness } from '../src/model-array-uniqueness.js';

type Comparator = 'itemBounds' | 'uniqueness';
type Label = {
  path?: string[];
  constraint?: 'collection' | 'items';
  code: string;
};
type Result = {
  status: 'complete' | 'inconclusive';
  evidenceLevel: 'model_inferred';
  diagnostics: readonly {
    code: string;
    path?: readonly string[];
    property?: string;
    evidenceLevel: 'model_inferred';
  }[];
};
type Projection = {
  before: unknown;
  after: unknown;
  expected: Label[];
  expectedStatus: 'complete' | 'inconclusive';
};
type Case = { id: string; projections: Record<Comparator, Projection> };
type Corpus = { version: number; cases: Case[] };

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/output-array-restriction-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'new-collection-uniqueness',
  'tightened-numeric-item-bound',
  'combined-collection-and-item-change',
  'relaxed-constraints',
  'corrected-input-no-delta',
  'unsupported-item-schemas',
];
const comparators: Record<Comparator, (before: unknown, after: unknown) => Result> = {
  itemBounds: compareModelArrayItemBounds,
  uniqueness: compareModelArrayUniqueness,
};

function identity(label: Label): string {
  return JSON.stringify([label.path ?? null, label.constraint ?? null, label.code]);
}

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => identity(label) === identity(observation));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  for (const item of corpus.cases)
    expect(Object.keys(item.projections).sort()).toEqual(Object.keys(comparators).sort());
  return corpus;
}

function labels(result: Result, comparator: Comparator): Label[] {
  return result.diagnostics.map((diagnostic) => {
    expect(diagnostic.evidenceLevel).toBe('model_inferred');
    if (diagnostic.code === 'inconclusive') return { code: diagnostic.code };
    if (comparator === 'uniqueness') {
      if (!diagnostic.property) throw new Error('uniqueness diagnostic has no property');
      return { path: [diagnostic.property], constraint: 'collection', code: diagnostic.code };
    }
    if (!diagnostic.path) throw new Error('item bounds diagnostic has no path');
    return {
      path: [...diagnostic.path],
      constraint: 'items',
      code: diagnostic.code,
    };
  });
}

function evaluate(item: Case, comparator: Comparator): Result {
  const projection = item.projections[comparator];
  return comparators[comparator](projection.before, projection.after);
}

describe('ModelGuard output array restriction corpus v1', () => {
  it('replays independently labeled projections and scores each comparator separately', () => {
    const corpus = loadCorpus();
    const totals: Record<Comparator, { truePositives: number; extras: number; misses: number }> = {
      itemBounds: { truePositives: 0, extras: 0, misses: 0 },
      uniqueness: { truePositives: 0, extras: 0, misses: 0 },
    };
    const inconclusive: Record<Comparator, string[]> = { itemBounds: [], uniqueness: [] };

    for (const item of corpus.cases) {
      for (const comparator of Object.keys(comparators) as Comparator[]) {
        const projection = item.projections[comparator];
        const result = evaluate(item, comparator);
        expect(result.status, `${item.id}/${comparator}`).toBe(projection.expectedStatus);
        expect(result.evidenceLevel, `${item.id}/${comparator}: evidence ceiling`).toBe(
          'model_inferred',
        );
        const observed = labels(result, comparator);
        if (projection.expectedStatus === 'inconclusive') {
          expect(observed, `${item.id}/${comparator}: uncertainty`).toEqual([
            { code: 'inconclusive' },
          ]);
          expect(projection.expected).toEqual([]);
          inconclusive[comparator].push(item.id);
          continue;
        }

        const measured = score(projection.expected, observed);
        expect(measured.extras, `${item.id}/${comparator}: extra diagnostics`).toBe(0);
        expect(measured.misses, `${item.id}/${comparator}: missing diagnostics`).toBe(0);
        totals[comparator].truePositives += measured.truePositives;
        totals[comparator].extras += measured.extras;
        totals[comparator].misses += measured.misses;
      }
    }

    for (const comparator of Object.keys(comparators) as Comparator[]) {
      const total = totals[comparator];
      const precision = total.truePositives / (total.truePositives + total.extras);
      const recall = total.truePositives / (total.truePositives + total.misses);
      console.info(`ModelGuard ${comparator} supported-comparison scores`, {
        ...total,
        precision,
        recall,
        inconclusiveCases: inconclusive[comparator].length,
      });
      expect(total).toEqual({ truePositives: 2, extras: 0, misses: 0 });
      expect(precision).toBe(1);
      expect(recall).toBe(1);
      expect(inconclusive[comparator]).toEqual(['unsupported-item-schemas']);
    }
  });

  it('counts a changed expected identity as both an extra and a miss', () => {
    const item = loadCorpus().cases.find(({ id }) => id === 'tightened-numeric-item-bound')!;
    const observed = labels(evaluate(item, 'itemBounds'), 'itemBounds');
    const mutatedExpected = item.projections.itemBounds.expected.map((label) => ({
      ...label,
      path: ['otherValues', '$item'],
    }));
    expect(score(mutatedExpected, observed)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });

  it('labels array collection restrictions separately from element restrictions', () => {
    const item = loadCorpus().cases.find(({ id }) => id === 'combined-collection-and-item-change')!;
    expect(item.projections.uniqueness.expected[0]).toMatchObject({
      path: ['values'],
      constraint: 'collection',
    });
    expect(item.projections.itemBounds.expected[0]).toMatchObject({
      path: ['values', '$item'],
      constraint: 'items',
    });
  });
});
