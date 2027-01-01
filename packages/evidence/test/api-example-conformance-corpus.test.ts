import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_EXAMPLE_FIT_VERSION,
  compareOpenApiResponseExampleFit,
} from '../src/openapi-response-example-fit.js';

type Diagnostic = { code: string; [key: string]: unknown };
type Category = 'defect' | 'clean' | 'external-unresolved' | 'inconclusive';

interface CorpusCase {
  id: string;
  category: Category;
  expectedStatus: 'complete' | 'inconclusive';
  before: unknown;
  after: unknown;
  expected: Diagnostic[];
  forbiddenSubstrings: string[];
}

interface Corpus {
  version: number;
  cases: CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/api-example-conformance-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

const requiredIds = [
  'stale-example-after-enum-contraction',
  'edited-example-outside-unchanged-enum',
  'repaired-example-with-enum-contraction',
  'identical-property-in-distinct-scopes',
  'valid-zero-and-false-values',
  'external-example-unresolved',
  'unsupported-schema-ref',
] as const;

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

function matchOneToOne(actual: readonly Diagnostic[], expected: readonly Diagnostic[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(diagnostic));
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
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

describe('APIShield API example conformance corpus v1', () => {
  it('replays every labeled case, separates inconclusive and external cases, and reports raw scores', () => {
    const corpus = loadCorpus();
    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    let defectCases = 0;
    let cleanCases = 0;
    let externalUnresolvedCases = 0;
    let inconclusiveCases = 0;

    for (const item of corpus.cases) {
      const result = compareOpenApiResponseExampleFit(item.before, item.after);
      expect(result.validatorVersion, item.id).toBe(OPENAPI_RESPONSE_EXAMPLE_FIT_VERSION);
      expect(result.status, `${item.id}: status`).toBe(item.expectedStatus);

      const serialized = JSON.stringify(result);
      for (const secret of item.forbiddenSubstrings) {
        expect(serialized, `${item.id}: leaked ${secret}`).not.toContain(secret);
      }

      const measured = matchOneToOne(result.diagnostics, item.expected);
      expect(measured.falsePositives, `${item.id}: extra diagnostics`).toBe(0);
      expect(measured.falseNegatives, `${item.id}: missing diagnostics`).toBe(0);

      if (item.category === 'inconclusive') {
        inconclusiveCases++;
        expect(result.status).toBe('inconclusive');
        expect(result.diagnostics).toEqual([{ code: 'inconclusive' }]);
      } else if (item.category === 'external-unresolved') {
        externalUnresolvedCases++;
        expect(result.status).toBe('complete');
        expect(result.diagnostics).toEqual([]);
      } else {
        if (item.category === 'defect') defectCases++;
        if (item.category === 'clean') cleanCases++;
        truePositives += measured.truePositives;
        falsePositives += measured.falsePositives;
        falseNegatives += measured.falseNegatives;
      }
    }

    const precision = truePositives / (truePositives + falsePositives);
    const recall = truePositives / (truePositives + falseNegatives);
    const report = {
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_FIT_VERSION,
      truePositives,
      falsePositives,
      falseNegatives,
      precision,
      recall,
      defectCases,
      cleanCases,
      externalUnresolvedCases,
      inconclusiveCases,
    };
    console.info('APIShield example conformance corpus scores', report);

    expect(report).toEqual({
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_FIT_VERSION,
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
      defectCases: 3,
      cleanCases: 2,
      externalUnresolvedCases: 1,
      inconclusiveCases: 1,
    });
  });

  it('keeps external examples unresolved without failing or leaking URLs', () => {
    const corpus = loadCorpus();
    const external = corpus.cases.find(({ id }) => id === 'external-example-unresolved')!;
    const result = compareOpenApiResponseExampleFit(external.before, external.after);
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
    const serialized = JSON.stringify(result);
    for (const forbidden of external.forbiddenSubstrings) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it('separates identical property names across response status and media type scopes', () => {
    const corpus = loadCorpus();
    const scoped = corpus.cases.find(({ id }) => id === 'identical-property-in-distinct-scopes')!;
    const result = compareOpenApiResponseExampleFit(scoped.before, scoped.after);
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'invalid-response-example-enum',
        path: '/jobs',
        method: 'post',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'sample',
        property: 'state',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('fails one-to-one grading when a label has the wrong location or example identity', () => {
    const corpus = loadCorpus();
    const seeded = corpus.cases.find(({ id }) => id === 'stale-example-after-enum-contraction')!;
    const actual = compareOpenApiResponseExampleFit(seeded.before, seeded.after).diagnostics;

    const wrongExampleName = [{ ...seeded.expected[0]!, exampleName: 'renamed' }];
    expect(matchOneToOne(actual, wrongExampleName)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });

    const wrongStatus = [{ ...seeded.expected[0]!, status: '201' }];
    expect(matchOneToOne(actual, wrongStatus)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
  });

  it('keeps zero and false scalar enum values clean', () => {
    const corpus = loadCorpus();
    const scalars = corpus.cases.find(({ id }) => id === 'valid-zero-and-false-values')!;
    const result = compareOpenApiResponseExampleFit(scalars.before, scalars.after);
    expect(result).toEqual({
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_FIT_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });
});
