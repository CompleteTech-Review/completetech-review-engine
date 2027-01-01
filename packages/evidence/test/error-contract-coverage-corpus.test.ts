import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareOpenApiErrorResponseLoss } from '../src/openapi-error-response-loss.js';
import { compareOpenApiOperationIds } from '../src/openapi-operation-id-delta.js';

type Diagnostic = { code: string; [key: string]: unknown };
type Kind = 'operationIds' | 'errorResponses';
type Comparison = { status: 'complete' | 'inconclusive'; diagnostics: readonly Diagnostic[] };
interface CorpusCase {
  id: string;
  before: unknown;
  after: unknown;
  expected: Record<Kind, Diagnostic[]> & { unavailable?: boolean };
}

const corpusPath = fileURLToPath(
  new URL('./fixtures/evaluation/error-contract-coverage-corpus-v1/corpus.json', import.meta.url),
);
const helpers: Record<Kind, (before: unknown, after: unknown) => Comparison> = {
  operationIds: compareOpenApiOperationIds,
  errorResponses: compareOpenApiErrorResponseLoss,
};
const requiredIds = [
  'swapped-ids-do-not-transfer-error-observations',
  'explicit-error-removed-with-default-coverage',
  'last-applicable-error-fallback-removed',
  'unrelated-success-response-edit',
  'restored-error-declarations',
  'unsupported-response-reference-unavailable',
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

function score(actual: readonly Diagnostic[], expected: readonly Diagnostic[], kind: Kind) {
  const identity = (item: Diagnostic) =>
    kind === 'errorResponses'
      ? [item.path, item.method, item.code, item.status]
      : [item.path, item.method, item.code, item.previousOperationId, item.operationId];
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const key = canonical(identity(diagnostic));
    const index = remaining.findIndex((label) => canonical(identity(label)) === key);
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
    precisionDenominator: truePositives + extras,
    recallDenominator: truePositives + misses,
    precision: truePositives + extras ? truePositives / (truePositives + extras) : null,
    recall: truePositives + misses ? truePositives / (truePositives + misses) : null,
  };
}

function loadCorpus(): CorpusCase[] {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
    version: number;
    cases: CorpusCase[];
  };
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  for (const item of corpus.cases)
    expect(
      Object.keys(item.expected)
        .filter((key) => key !== 'unavailable')
        .sort(),
    ).toEqual(Object.keys(helpers).sort());
  return corpus.cases;
}

describe('OpenAPI error contract coverage corpus v1', () => {
  it('replays both helpers against independent case labels and scores complete evidence', () => {
    const cases = loadCorpus();
    const totals: Record<Kind, { truePositives: number; extras: number; misses: number }> = {
      operationIds: { truePositives: 0, extras: 0, misses: 0 },
      errorResponses: { truePositives: 0, extras: 0, misses: 0 },
    };
    let unavailableErrorComparisons = 0;
    const cleanControls = new Set([
      'unrelated-success-response-edit',
      'restored-error-declarations',
    ]);
    let cleanControlComparisons = 0;

    for (const item of cases) {
      for (const kind of Object.keys(helpers) as Kind[]) {
        const result = helpers[kind](item.before, item.after);
        const expected = item.expected[kind];
        const unavailable = kind === 'errorResponses' && item.expected.unavailable === true;
        expect(result.status, `${item.id}/${kind} status`).toBe(
          unavailable ? 'inconclusive' : 'complete',
        );
        expect(score(result.diagnostics, expected, kind).extras, `${item.id}/${kind} extras`).toBe(
          0,
        );
        expect(score(result.diagnostics, expected, kind).misses, `${item.id}/${kind} misses`).toBe(
          0,
        );
        if (unavailable) {
          unavailableErrorComparisons++;
        } else {
          const measured = score(result.diagnostics, expected, kind);
          totals[kind].truePositives += measured.truePositives;
          totals[kind].extras += measured.extras;
          totals[kind].misses += measured.misses;
          if (cleanControls.has(item.id)) expect(result.diagnostics).toEqual([]);
          if (kind === 'errorResponses' && cleanControls.has(item.id)) cleanControlComparisons++;
        }
      }
    }

    expect(totals.operationIds).toEqual({ truePositives: 2, extras: 0, misses: 0 });
    expect(totals.errorResponses).toEqual({ truePositives: 7, extras: 0, misses: 0 });
    for (const total of Object.values(totals)) {
      expect(total.truePositives / (total.truePositives + total.extras)).toBe(1);
      expect(total.truePositives / (total.truePositives + total.misses)).toBe(1);
    }
    expect(cleanControlComparisons).toBe(2);
    expect(unavailableErrorComparisons).toBe(1);
  });

  it('matches error losses by original path, method, kind and applicable status', () => {
    const item = loadCorpus().find(
      ({ id }) => id === 'swapped-ids-do-not-transfer-error-observations',
    )!;
    const actual = compareOpenApiErrorResponseLoss(item.before, item.after).diagnostics;
    expect(actual).toEqual(item.expected.errorResponses);
    const changed = item.expected.errorResponses.map((diagnostic) =>
      diagnostic.method === 'get' ? { ...diagnostic, method: 'post' } : diagnostic,
    );
    expect(score(actual, changed, 'errorResponses')).toMatchObject({
      truePositives: 2,
      extras: 2,
      misses: 2,
      precisionDenominator: 4,
      recallDenominator: 4,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
