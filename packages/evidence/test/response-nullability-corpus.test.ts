import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compareOpenApiResponseNullability } from '../src/openapi-response-nullability.js';

type Diagnostic = { code: string; [key: string]: unknown };
interface CorpusCase {
  id: string;
  before: unknown;
  after: unknown;
  expected: Diagnostic[];
}
const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/response-nullability-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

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

function score(actual: readonly Diagnostic[], expected: readonly Diagnostic[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(diagnostic));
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

describe('APIShield response nullability corpus v1', () => {
  it('replays decoded fixtures and scores exact operation, response, media and property labels', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'widening-omitted-to-true-and-false-to-true',
      'narrowing-unchanged-and-type-substitution',
      'same-property-two-methods-and-statuses',
      'nearby-other-status-does-not-match-label',
      'unsupported-openapi-31-union',
    ]);

    const measured = corpus.cases.filter(
      ({ expected }) => !expected.some(({ code }) => code === 'inconclusive'),
    );
    const unsupported = corpus.cases.filter(({ expected }) =>
      expected.some(({ code }) => code === 'inconclusive'),
    );
    let truePositives = 0;
    let extras = 0;
    let misses = 0;
    for (const item of measured) {
      const result = compareOpenApiResponseNullability(item.before, item.after);
      expect(result.status, `${item.id}: comparison status`).toBe('complete');
      const measuredCase = score(result.diagnostics, item.expected);
      expect(measuredCase.extras, `${item.id}: extra diagnostics`).toBe(0);
      expect(measuredCase.misses, `${item.id}: missed labels`).toBe(0);
      truePositives += measuredCase.truePositives;
      extras += measuredCase.extras;
      misses += measuredCase.misses;
    }

    for (const item of unsupported) {
      const result = compareOpenApiResponseNullability(item.before, item.after);
      expect(result.status, `${item.id}: comparison status`).toBe('inconclusive');
      expect(result.diagnostics).toEqual(item.expected);
    }

    const precision = truePositives / (truePositives + extras);
    const recall = truePositives / (truePositives + misses);
    expect({
      truePositives,
      extras,
      misses,
      precision,
      recall,
      unsupported: unsupported.length,
    }).toEqual({
      truePositives: 5,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
      unsupported: 1,
    });
  });

  it('scores an intentionally wrong response status as both an extra and a miss', () => {
    const example = corpus.cases.find(
      ({ id }) => id === 'nearby-other-status-does-not-match-label',
    )!;
    const actual = compareOpenApiResponseNullability(example.before, example.after).diagnostics;
    const wrongExpected = example.expected.map((diagnostic) => ({ ...diagnostic, status: '200' }));
    expect(score(actual, wrongExpected)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
