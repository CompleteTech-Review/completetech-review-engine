import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareOpenApiResponseArrayEnums,
  type OpenApiResponseArrayEnumDiagnostic as Diagnostic,
} from '../src/openapi-response-array-enums.js';

type CorpusCase = {
  id: string;
  before: unknown;
  after: unknown;
  expected: {
    status: 'complete' | 'inconclusive';
    diagnostics: Diagnostic[];
  };
};

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/response-item-enums-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

function score<T>(actual: readonly T[], labels: readonly T[]) {
  const remaining = [...labels];
  for (const observation of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(observation, label));
    if (index !== -1) remaining.splice(index, 1);
  }
  const truePositives = labels.length - remaining.length;
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: labels.length ? truePositives / labels.length : null,
  };
}

type Observation = { caseId: string; diagnostic: Diagnostic };

function observations(caseId: string, diagnostics: readonly Diagnostic[]): Observation[] {
  return diagnostics.map((diagnostic) => ({ caseId, diagnostic }));
}

function members(observations: Observation[]) {
  return observations.flatMap(({ caseId, diagnostic }) => {
    if (diagnostic.code !== 'expanded-response-array-item-enum') {
      throw new Error(`${caseId} expected an item enum expansion, received ${diagnostic.code}`);
    }
    const { addedValues, addedCount, ...response } = diagnostic;
    expect(addedValues, caseId).toHaveLength(addedCount);
    return addedValues.map((value) => ({ caseId, ...response, value }));
  });
}

function measure(actual: Observation[], labels: Observation[]) {
  return {
    diagnostics: score(actual, labels),
    members: score(members(actual), members(labels)),
  };
}

describe('APIShield response item enums corpus v1', () => {
  it('matches complete diagnostics and typed members within each case', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'add-null-and-false-beside-strings',
      'composed-items-in-head',
      'exchange-members-at-constant-size',
      'narrow-item-enums',
      'referenced-items-in-base',
      'reorder-declarations-and-members',
      'swap-number-and-string-across-statuses',
    ]);

    const actual: Observation[] = [];
    const labels: Observation[] = [];
    let complete = 0;
    let inconclusive = 0;
    for (const { id, before, after, expected } of corpus.cases) {
      const result = compareOpenApiResponseArrayEnums(before, after);
      expect(result.status, id).toBe(expected.status);
      expect(result.truncated, id).toBeUndefined();
      if (expected.status === 'inconclusive') {
        expect(expected.diagnostics, id).toStrictEqual([{ code: 'inconclusive' }]);
        expect(result.diagnostics, id).toStrictEqual(expected.diagnostics);
        inconclusive++;
        continue;
      }

      complete++;
      actual.push(...observations(id, result.diagnostics));
      labels.push(...observations(id, expected.diagnostics));
    }

    const measured = { complete, inconclusive, ...measure(actual, labels) };
    console.info('APIShield response item enums v1', measured);
    expect(measured).toEqual({
      complete: 5,
      inconclusive: 2,
      diagnostics: { truePositives: 6, extras: 0, misses: 0, precision: 1, recall: 1 },
      members: { truePositives: 8, extras: 0, misses: 0, precision: 1, recall: 1 },
    });
  });

  it.each([
    { field: 'scalar type', change: { addedValues: ['1'] } },
    { field: 'response status', change: { status: '202' } },
  ])('counts an extra and a miss for a wrong $field', ({ change }) => {
    const item = corpus.cases.find(({ id }) => id === 'swap-number-and-string-across-statuses')!;
    const result = compareOpenApiResponseArrayEnums(item.before, item.after);
    const wrong = item.expected.diagnostics.map((label) =>
      label.code === 'expanded-response-array-item-enum' && label.status === '200'
        ? { ...label, ...change }
        : label,
    );
    const penalty = { truePositives: 1, extras: 1, misses: 1, precision: 0.5, recall: 0.5 };
    expect(
      measure(observations(item.id, result.diagnostics), observations(item.id, wrong)),
    ).toEqual({
      diagnostics: penalty,
      members: penalty,
    });
  });

  it('consumes each label and observation at most once', () => {
    const item = corpus.cases.find(({ id }) => id === 'add-null-and-false-beside-strings')!;
    const { diagnostics } = compareOpenApiResponseArrayEnums(item.before, item.after);
    const labels = item.expected.diagnostics;
    expect(score([...diagnostics, ...diagnostics], labels)).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
    expect(score(diagnostics, [...labels, ...labels])).toEqual({
      truePositives: 1,
      extras: 0,
      misses: 1,
      precision: 1,
      recall: 0.5,
    });
  });
});
