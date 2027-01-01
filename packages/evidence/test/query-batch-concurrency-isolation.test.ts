import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareLoopQueryBatching } from '../src/loop-query-batching.js';
import { compareLoopQuerySerialization } from '../src/loop-query-serialization.js';

type Diagnostic = { code: string; [key: string]: unknown };
type Case = {
  id: string;
  itemCount: number | null;
  workItemCount: number | null;
  before: unknown;
  after: unknown;
  expectedBatch: Diagnostic[];
  expectedSerialization: Diagnostic[];
};
type Corpus = { version: number; cases: Case[] };

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/query-batch-concurrency-isolation-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'batch-size-only',
  'concurrency-only',
  'both-regressions',
  'opposite-directions',
  'clean-rounding-boundaries',
  'moved-site-and-function-scoped-identifiers',
  'unresolved-independent-limits',
];

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function score(actual: readonly Diagnostic[], expected: readonly Diagnostic[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(diagnostic));
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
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
  return corpus;
}

function evaluateBatch(item: Case) {
  return compareLoopQueryBatching({
    before: item.before as never,
    after: item.after as never,
    itemCount: item.itemCount,
  });
}

function evaluateSerialization(item: Case) {
  return compareLoopQuerySerialization({
    before: item.before as never,
    after: item.after as never,
    workItemCount: item.workItemCount,
  });
}

function measuredCases(corpus: Corpus, key: 'expectedBatch' | 'expectedSerialization') {
  return corpus.cases.filter((item) => !item[key].some(({ code }) => code === 'inconclusive'));
}

describe('PerfLens request batching and dispatch concurrency isolation corpus v1', () => {
  it('replays independent hand labels and scores each regression family separately', () => {
    const corpus = loadCorpus();
    let indeterminateBatch = 0;
    let indeterminateSerialization = 0;

    for (const item of corpus.cases) {
      const batch = evaluateBatch(item);
      const serialization = evaluateSerialization(item);
      expect(batch.evidenceLevel, `${item.id}: batching evidence`).toBe('model_inferred');
      expect(serialization.evidenceLevel, `${item.id}: serialization evidence`).toBe(
        'model_inferred',
      );
      const batchIndeterminate = item.expectedBatch.some(({ code }) => code === 'inconclusive');
      const serializationIndeterminate = item.expectedSerialization.some(
        ({ code }) => code === 'inconclusive',
      );
      expect(batch.status, `${item.id}: batching status`).toBe(
        batchIndeterminate ? 'inconclusive' : 'complete',
      );
      expect(serialization.status, `${item.id}: serialization status`).toBe(
        serializationIndeterminate ? 'inconclusive' : 'complete',
      );
      expect(batch.diagnostics, `${item.id}: batching labels`).toEqual(item.expectedBatch);
      expect(serialization.diagnostics, `${item.id}: serialization labels`).toEqual(
        item.expectedSerialization,
      );
      indeterminateBatch += Number(batchIndeterminate);
      indeterminateSerialization += Number(serializationIndeterminate);
    }

    const batchMeasured = measuredCases(corpus, 'expectedBatch');
    const serializationMeasured = measuredCases(corpus, 'expectedSerialization');
    const batchScore = batchMeasured.reduce(
      (total, item) => {
        const current = score(evaluateBatch(item).diagnostics, item.expectedBatch);
        return {
          truePositives: total.truePositives + current.truePositives,
          extras: total.extras + current.extras,
          misses: total.misses + current.misses,
        };
      },
      { truePositives: 0, extras: 0, misses: 0 },
    );
    const serializationScore = serializationMeasured.reduce(
      (total, item) => {
        const current = score(evaluateSerialization(item).diagnostics, item.expectedSerialization);
        return {
          truePositives: total.truePositives + current.truePositives,
          extras: total.extras + current.extras,
          misses: total.misses + current.misses,
        };
      },
      { truePositives: 0, extras: 0, misses: 0 },
    );

    expect(batchScore).toEqual({ truePositives: 3, extras: 0, misses: 0 });
    expect(serializationScore).toEqual({ truePositives: 4, extras: 0, misses: 0 });
    expect(batchScore.truePositives / (batchScore.truePositives + batchScore.extras)).toBe(1);
    expect(batchScore.truePositives / (batchScore.truePositives + batchScore.misses)).toBe(1);
    expect(
      serializationScore.truePositives /
        (serializationScore.truePositives + serializationScore.extras),
    ).toBe(1);
    expect(
      serializationScore.truePositives /
        (serializationScore.truePositives + serializationScore.misses),
    ).toBe(1);
    expect({ indeterminateBatch, indeterminateSerialization }).toEqual({
      indeterminateBatch: 1,
      indeterminateSerialization: 1,
    });
  });

  it('keeps the shared fixture to normalized site and independent count fields', () => {
    const siteKeys = [
      'batchSize',
      'concurrencyLimit',
      'file',
      'functionIdentity',
      'functionName',
      'line',
      'multiplicity',
      'siteIdentity',
    ];
    for (const item of loadCorpus().cases) {
      for (const snapshot of [item.before, item.after] as Array<{ sites: object[] }>) {
        for (const site of snapshot.sites) expect(Object.keys(site).sort()).toEqual(siteKeys);
      }
      expect(item).toHaveProperty('itemCount');
      expect(item).toHaveProperty('workItemCount');
    }
  });
});
