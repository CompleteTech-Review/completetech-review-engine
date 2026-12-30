import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareOpenApiRequestMediaLoss } from '../src/openapi-request-media-loss.js';
import { compareOpenApiResponseMedia } from '../src/openapi-response-media-delta.js';

type Diagnostic = { code: string; [key: string]: unknown };
type Direction = 'requestMedia' | 'responseMedia';
type Case = {
  id: string;
  before: unknown;
  after: unknown;
  expected: Record<Direction, Diagnostic[]>;
};
type Corpus = { version: number; cases: Case[] };
type Comparison = { status: 'complete' | 'inconclusive'; diagnostics: readonly Diagnostic[] };

const path = fileURLToPath(
  new URL('../../../fixtures/evaluation/media-contract-corpus-v1/corpus.json', import.meta.url),
);
const requiredIds = [
  'same-path-request-and-response-losses',
  'repeated-media-loss-at-success-statuses',
  'reordered-maps-have-no-loss',
  'restored-request-format',
  'entirely-removed-response-operation',
  'unresolved-request-reference',
];
const compare: Record<Direction, (before: unknown, after: unknown) => Comparison> = {
  requestMedia: compareOpenApiRequestMediaLoss,
  responseMedia: compareOpenApiResponseMedia,
};

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

function score(actual: readonly Diagnostic[], expected: readonly Diagnostic[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(diagnostic));
    if (index >= 0) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(path, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

function evaluate(item: Case, direction: Direction): Comparison {
  return compare[direction](item.before, item.after);
}

describe('APIShield request and response media corpus v1', () => {
  it('scores hand-authored labels one to one on the same decoded document pair', () => {
    const corpus = loadCorpus();
    const totals: Record<Direction, { truePositives: number; extras: number; misses: number }> = {
      requestMedia: { truePositives: 0, extras: 0, misses: 0 },
      responseMedia: { truePositives: 0, extras: 0, misses: 0 },
    };
    const unavailable: Record<Direction, number> = { requestMedia: 0, responseMedia: 0 };

    for (const item of corpus.cases) {
      for (const direction of Object.keys(compare) as Direction[]) {
        const expected = item.expected[direction];
        const result = evaluate(item, direction);
        const status = expected.some(({ code }) => code === 'inconclusive')
          ? 'inconclusive'
          : 'complete';
        expect(result.status, `${item.id}/${direction} status`).toBe(status);
        const measured = score(result.diagnostics, expected);
        expect(measured.extras, `${item.id}/${direction} extras`).toBe(0);
        expect(measured.misses, `${item.id}/${direction} misses`).toBe(0);
        if (status === 'inconclusive') unavailable[direction]++;
        else {
          totals[direction].truePositives += measured.truePositives;
          totals[direction].extras += measured.extras;
          totals[direction].misses += measured.misses;
        }
      }
    }

    expect(totals.requestMedia).toEqual({ truePositives: 1, extras: 0, misses: 0 });
    expect(totals.responseMedia).toEqual({ truePositives: 2, extras: 0, misses: 0 });
    expect(unavailable).toEqual({ requestMedia: 1, responseMedia: 3 });
    for (const direction of Object.keys(compare) as Direction[]) {
      const total = totals[direction];
      const precision = total.truePositives / (total.truePositives + total.extras);
      const recall = total.truePositives / (total.truePositives + total.misses);
      expect(precision).toBe(1);
      expect(recall).toBe(1);
    }
  });

  it('detects a swapped direction label even when the label count is unchanged', () => {
    const item = loadCorpus().cases.find(
      ({ id }) => id === 'same-path-request-and-response-losses',
    )!;
    const requestActual = evaluate(item, 'requestMedia').diagnostics;
    const swappedIntoResponse = requestActual;
    expect(swappedIntoResponse).toHaveLength(item.expected.responseMedia.length);
    expect(score(evaluate(item, 'responseMedia').diagnostics, swappedIntoResponse)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
    });
  });

  it('keeps unsupported combined input distinct from a clean comparison', () => {
    const corpus = loadCorpus();
    const combined = corpus.cases.find(({ id }) => id === 'same-path-request-and-response-losses')!;
    const clean = corpus.cases.find(({ id }) => id === 'reordered-maps-have-no-loss')!;
    expect(evaluate(combined, 'responseMedia').status).toBe('inconclusive');
    expect(evaluate(clean, 'responseMedia')).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      diagnostics: [],
    });
  });
});
