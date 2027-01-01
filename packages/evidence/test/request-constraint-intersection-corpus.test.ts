import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareOpenApiRequestNumberLimits } from '../src/openapi-request-number-limits.js';
import { compareOpenApiRequestStringLimits } from '../src/openapi-request-string-limits.js';

type NumberDiagnostic = ReturnType<typeof compareOpenApiRequestNumberLimits>['diagnostics'][number];
type StringDiagnostic = ReturnType<typeof compareOpenApiRequestStringLimits>['diagnostics'][number];
interface Case {
  id: string;
  evidence: 'available' | 'unavailable';
  before: unknown;
  after: unknown;
  expectedNumber: NumberDiagnostic[];
  expectedString: StringDiagnostic[];
}
interface Corpus {
  version: number;
  cases: Case[];
}

const corpusPath = fileURLToPath(
  new URL(
    './fixtures/evaluation/request-constraint-intersection-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'checkout-both-directions-tighten',
  'checkout-exclusive-minimum-tightens',
  'checkout-optional-bounds-become-explicit',
  'checkout-get-bounds-widen-clean-control',
  'checkout-unresolved-schema-unavailable',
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

function reverseObjectOrder(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reverseObjectOrder);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .reverse()
        .map(([key, item]) => [key, reverseObjectOrder(item)]),
    );
  }
  return value;
}

function projectTypes(value: unknown, accepted: readonly string[]): unknown {
  const projected = structuredClone(value) as Record<string, unknown>;
  if (!projected || typeof projected !== 'object' || !projected.paths) return projected;
  const paths = projected.paths as Record<string, Record<string, Record<string, unknown>>>;
  for (const pathItem of Object.values(paths)) {
    for (const [method, operation] of Object.entries(pathItem)) {
      if (method === 'parameters' || !operation?.requestBody) continue;
      const requestBody = operation.requestBody as Record<string, unknown>;
      const content = requestBody.content as Record<string, Record<string, unknown>> | undefined;
      const schema = content?.['application/json']?.schema as
        { properties?: Record<string, { type?: string }> } | undefined;
      if (!schema?.properties) continue;
      schema.properties = Object.fromEntries(
        Object.entries(schema.properties).filter(([, property]) =>
          accepted.includes(property.type ?? ''),
        ),
      );
    }
  }
  return projected;
}

function score<T>(actual: readonly T[], expected: readonly T[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(item));
    if (index !== -1) {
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
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('APIShield request constraint intersection corpus v1', () => {
  it('scores numeric and string constraints one to one, keeping unavailable evidence separate', () => {
    const corpus = loadCorpus();
    const total = { truePositives: 0, extras: 0, misses: 0 };
    let unavailableCases = 0;

    for (const item of corpus.cases) {
      const numberBefore = projectTypes(item.before, ['number', 'integer']);
      const numberAfter = projectTypes(item.after, ['number', 'integer']);
      const stringBefore = projectTypes(item.before, ['string']);
      const stringAfter = projectTypes(item.after, ['string']);
      const numberResult = compareOpenApiRequestNumberLimits(numberBefore, numberAfter);
      const stringResult = compareOpenApiRequestStringLimits(stringBefore, stringAfter);
      const reorderedNumber = compareOpenApiRequestNumberLimits(
        reverseObjectOrder(numberBefore),
        reverseObjectOrder(numberAfter),
      );
      const reorderedString = compareOpenApiRequestStringLimits(
        reverseObjectOrder(stringBefore),
        reverseObjectOrder(stringAfter),
      );
      expect(reorderedNumber, `${item.id}: numeric declaration order`).toEqual(numberResult);
      expect(reorderedString, `${item.id}: string declaration order`).toEqual(stringResult);
      const expectedStatus = item.evidence === 'unavailable' ? 'inconclusive' : 'complete';
      expect(numberResult.status, `${item.id}: numeric status`).toBe(expectedStatus);
      expect(stringResult.status, `${item.id}: string status`).toBe(expectedStatus);
      if (item.evidence === 'unavailable') {
        unavailableCases++;
        expect(item.expectedNumber).toEqual([{ code: 'inconclusive' }]);
        expect(item.expectedString).toEqual([{ code: 'inconclusive' }]);
        continue;
      }
      const numberScore = score(numberResult.diagnostics, item.expectedNumber);
      const stringScore = score(stringResult.diagnostics, item.expectedString);
      expect(numberScore, `${item.id}: numeric labels`).toEqual({
        truePositives: item.expectedNumber.length,
        extras: 0,
        misses: 0,
      });
      expect(stringScore, `${item.id}: string labels`).toEqual({
        truePositives: item.expectedString.length,
        extras: 0,
        misses: 0,
      });
      total.truePositives += numberScore.truePositives + stringScore.truePositives;
      total.extras += numberScore.extras + stringScore.extras;
      total.misses += numberScore.misses + stringScore.misses;
    }

    const precision = total.truePositives / (total.truePositives + total.extras);
    const recall = total.truePositives / (total.truePositives + total.misses);
    console.info('APIShield request-constraint complete-evidence scores', {
      ...total,
      precision,
      recall,
      unavailableCases,
    });
    expect(total).toEqual({ truePositives: 9, extras: 0, misses: 0 });
    expect(unavailableCases).toBe(1);
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('shows a perturbed path label as one miss and one extra', () => {
    const item = loadCorpus().cases.find(({ id }) => id === 'checkout-both-directions-tighten')!;
    const actual = compareOpenApiRequestNumberLimits(
      projectTypes(item.before, ['number', 'integer']),
      projectTypes(item.after, ['number', 'integer']),
    ).diagnostics;
    const changed = item.expectedNumber.map((label, index) =>
      index === 0 && 'path' in label ? ({ ...label, path: '/wrong' } as NumberDiagnostic) : label,
    );
    expect(score(actual, changed)).toEqual({ truePositives: 1, extras: 1, misses: 1 });
  });
});
