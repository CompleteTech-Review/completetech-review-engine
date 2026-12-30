import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareLoopQueryRowLimits } from '../src/loop-query-row-limits.js';

type Diagnostic = { code: string; [key: string]: unknown };
type Case = {
  id: string;
  before: unknown;
  after: unknown;
  expected: Diagnostic[];
};
type Corpus = { version: number; cases: Case[] };

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/repeated-query-limit-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'moved-site-loses-limit',
  'same-site-name-scoped-to-function',
  'restored-limit-clean',
  'smaller-finite-bound-clean',
  'incomplete-before-inventory',
  'incomplete-after-inventory',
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

function evaluate(item: Case) {
  return compareLoopQueryRowLimits({ before: item.before as never, after: item.after as never });
}

describe('PerfLens repeated query row limit corpus v1', () => {
  it('scores exact independently-authored labels one to one', () => {
    const corpus = loadCorpus();
    let truePositives = 0;
    let extras = 0;
    let misses = 0;
    let availableExpected = 0;
    let unavailable = 0;

    for (const item of corpus.cases) {
      const result = evaluate(item);
      const inconclusive = item.expected.some(({ code }) => code === 'inconclusive');
      expect(result.status, item.id).toBe(inconclusive ? 'inconclusive' : 'complete');
      expect(result.evidenceLevel, item.id).toBe('model_inferred');
      const measured = score(result.diagnostics, item.expected);
      expect(measured.extras, `${item.id}: extra diagnostics`).toBe(0);
      expect(measured.misses, `${item.id}: missing diagnostics`).toBe(0);
      if (inconclusive) unavailable++;
      else {
        truePositives += measured.truePositives;
        extras += measured.extras;
        misses += measured.misses;
        availableExpected += item.expected.length;
      }
    }

    const actualCount = truePositives + extras;
    const precision = truePositives / actualCount;
    const recall = truePositives / (truePositives + misses);
    expect({ truePositives, extras, misses, unavailable }).toEqual({
      truePositives: 2,
      extras: 0,
      misses: 0,
      unavailable: 2,
    });
    expect(availableExpected).toBe(2);
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('counts a changed expected label as one miss and one extra', () => {
    const item = loadCorpus().cases.find(({ id }) => id === 'moved-site-loses-limit')!;
    const actual = evaluate(item).diagnostics;
    const changed = [{ ...item.expected[0]!, siteIdentity: 'different-site' }];
    expect(score(actual, changed)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });

  it('keeps both incomplete inventory directions independently inconclusive', () => {
    const corpus = loadCorpus();
    for (const id of ['incomplete-before-inventory', 'incomplete-after-inventory']) {
      const item = corpus.cases.find((candidate) => candidate.id === id)!;
      expect(evaluate(item).diagnostics, id).toEqual([{ code: 'inconclusive' }]);
      expect(score(evaluate(item).diagnostics, item.expected)).toMatchObject({
        truePositives: 1,
        extras: 0,
        misses: 0,
      });
    }
  });

  it('keeps fixture entries to the normalized observation fields', () => {
    const siteKeys = [
      'effectiveLimit',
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
      expect(evaluate(item).evidenceLevel).toBe('model_inferred');
    }
  });
});
