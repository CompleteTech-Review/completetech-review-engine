import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareOpenApiParameterContentLoss } from '../src/openapi-parameter-content-loss.js';
import { compareOpenApiResponseHeaderMedia } from '../src/openapi-response-header-media.js';

type ParameterDiagnostic = ReturnType<
  typeof compareOpenApiParameterContentLoss
>['diagnostics'][number];
type HeaderDiagnostic = ReturnType<typeof compareOpenApiResponseHeaderMedia>['diagnostics'][number];
interface Case {
  id: string;
  head: 'seeded' | 'clean' | 'malformed';
  before: unknown;
  after: unknown;
  expected: { parameter: ParameterDiagnostic[]; responseHeader: HeaderDiagnostic[] };
}
interface Corpus {
  version: number;
  cases: Case[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/openapi-media-retention-v1/corpus.json', import.meta.url),
);
const requiredIds = [
  'three-operations-request-and-response-media-loss',
  'case-only-identities-and-reserved-headers-clean',
  'invalid-parameter-content-and-schema-inconclusive',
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

function score(actual: readonly unknown[], expected: readonly unknown[]) {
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

describe('OpenAPI media retention corpus v1', () => {
  it('scores each comparator against only its independently labeled diagnostics', () => {
    const corpus = loadCorpus();
    const totals = {
      parameter: { truePositives: 0, extras: 0, misses: 0 },
      responseHeader: { truePositives: 0, extras: 0, misses: 0 },
    };
    let malformedCases = 0;
    let cleanFalsePositives = 0;

    for (const item of corpus.cases) {
      const parameter = compareOpenApiParameterContentLoss(item.before, item.after);
      const responseHeader = compareOpenApiResponseHeaderMedia(item.before, item.after);
      const isMalformed = item.head === 'malformed';
      expect(parameter.status, `${item.id}: parameter status`).toBe(
        isMalformed ? 'inconclusive' : 'complete',
      );
      expect(responseHeader.status, `${item.id}: response header status`).toBe('complete');
      if (isMalformed) {
        expect(parameter.diagnostics).toEqual([{ code: 'inconclusive' }]);
        expect(responseHeader.diagnostics).toEqual(item.expected.responseHeader);
        malformedCases++;
        continue;
      }
      const parameterScore = score(parameter.diagnostics, item.expected.parameter);
      const headerScore = score(responseHeader.diagnostics, item.expected.responseHeader);
      expect(parameterScore, `${item.id}: parameter labels`).toMatchObject({
        extras: 0,
        misses: 0,
      });
      expect(headerScore, `${item.id}: response header labels`).toMatchObject({
        extras: 0,
        misses: 0,
      });
      totals.parameter = {
        truePositives: totals.parameter.truePositives + parameterScore.truePositives,
        extras: totals.parameter.extras + parameterScore.extras,
        misses: totals.parameter.misses + parameterScore.misses,
      };
      totals.responseHeader = {
        truePositives: totals.responseHeader.truePositives + headerScore.truePositives,
        extras: totals.responseHeader.extras + headerScore.extras,
        misses: totals.responseHeader.misses + headerScore.misses,
      };
      if (item.head === 'clean') {
        cleanFalsePositives += parameterScore.extras + headerScore.extras;
      }
    }

    expect(totals.parameter).toEqual({ truePositives: 2, extras: 0, misses: 0 });
    expect(totals.responseHeader).toEqual({ truePositives: 2, extras: 0, misses: 0 });
    expect(
      totals.parameter.truePositives / (totals.parameter.truePositives + totals.parameter.extras),
    ).toBe(1);
    expect(
      totals.parameter.truePositives / (totals.parameter.truePositives + totals.parameter.misses),
    ).toBe(1);
    expect(
      totals.responseHeader.truePositives /
        (totals.responseHeader.truePositives + totals.responseHeader.extras),
    ).toBe(1);
    expect(
      totals.responseHeader.truePositives /
        (totals.responseHeader.truePositives + totals.responseHeader.misses),
    ).toBe(1);
    expect(cleanFalsePositives).toBe(0);
    expect(malformedCases).toBe(1);
  });

  it('does not let one direction earn credit for the other direction', () => {
    const seeded = loadCorpus().cases.find(
      ({ id }) => id === 'three-operations-request-and-response-media-loss',
    )!;
    const parameter = compareOpenApiParameterContentLoss(seeded.before, seeded.after).diagnostics;
    const responseHeader = compareOpenApiResponseHeaderMedia(
      seeded.before,
      seeded.after,
    ).diagnostics;
    expect(score(parameter, seeded.expected.responseHeader)).toMatchObject({
      truePositives: 0,
      extras: 2,
      misses: 2,
    });
    expect(score(responseHeader, seeded.expected.parameter)).toMatchObject({
      truePositives: 0,
      extras: 2,
      misses: 2,
    });
  });
});
