import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { compareOpenApiParameterContentLoss } from '../src/openapi-parameter-content-loss.js';

type Comparison = ReturnType<typeof compareOpenApiParameterContentLoss>;
type Diagnostic = Comparison['diagnostics'][number];
interface Case {
  id: string;
  before: unknown;
  after: unknown;
  status: Comparison['status'];
  expected: Diagnostic[];
}

const corpusPath = new URL(
  '../../../fixtures/evaluation/parameter-media-replacement-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as { version: number; cases: Case[] };
const requiredIds = [
  'inherited-replacement-with-get-override',
  'local-removal-with-inheriting-get',
  'same-name-distinct-locations',
  'mixed-case-header-override',
  'reserved-name-in-query',
  'reserved-header-changes',
  'case-only-header-and-media',
  'nonretained-parameters-and-new-content',
  'multiple-media-before',
  'multiple-media-after-suppresses-removal',
  'duplicate-header-spellings',
];

function match(actual: readonly Diagnostic[], expected: readonly Diagnostic[]) {
  const misses = [...expected];
  const extras: Diagnostic[] = [];
  for (const observation of actual) {
    const index = misses.findIndex((label) => isDeepStrictEqual(label, observation));
    if (index === -1) extras.push(observation);
    else misses.splice(index, 1);
  }
  return { truePositives: expected.length - misses.length, extras, misses };
}

function score(matches: ReturnType<typeof match>[]) {
  let truePositives = 0;
  let extras = 0;
  let misses = 0;
  for (const result of matches) {
    truePositives += result.truePositives;
    extras += result.extras.length;
    misses += result.misses.length;
  }
  return {
    truePositives,
    extras,
    misses,
    precision: truePositives / (truePositives + extras),
    recall: truePositives / (truePositives + misses),
  };
}

describe('APIShield parameter media replacement corpus v1', () => {
  it('scores full diagnostics within each complete comparison and separates inconclusive cases', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
    const complete = [];
    let cleanCases = 0;
    let inconclusiveCases = 0;
    for (const item of corpus.cases) {
      const result = compareOpenApiParameterContentLoss(item.before, item.after);
      expect(result.validatorVersion, item.id).toBe('1.0.0');
      expect(result.status, item.id).toBe(item.status);
      if (item.status === 'inconclusive') {
        expect(item.expected, item.id).toStrictEqual([{ code: 'inconclusive' }]);
        expect(result.diagnostics, item.id).toStrictEqual(item.expected);
        inconclusiveCases++;
        continue;
      }
      if (item.expected.length === 0) cleanCases++;
      const measured = match(result.diagnostics, item.expected);
      expect(measured.extras, item.id).toEqual([]);
      expect(measured.misses, item.id).toEqual([]);
      complete.push(measured);
    }

    const summary = {
      completeCases: complete.length,
      cleanCases,
      inconclusiveCases,
      ...score(complete),
    };
    console.info('APIShield parameter media replacement v1', summary);
    expect(summary).toEqual({
      completeCases: 8,
      cleanCases: 3,
      inconclusiveCases: 3,
      truePositives: 6,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts a wrong sibling, location or media label as one extra and one miss', () => {
    const item = corpus.cases.find(({ id }) => id === 'inherited-replacement-with-get-override')!;
    const { diagnostics } = compareOpenApiParameterContentLoss(item.before, item.after);
    const [label] = item.expected;
    if (label?.code !== 'replaced-parameter-content-media-type')
      throw new Error('Missing replacement');
    for (const doc of [item.before, item.after]) {
      expect(doc).toMatchObject({
        paths: { [label.path]: { get: { parameters: [label.parameter] } } },
      });
    }
    for (const wrong of [
      { ...label, path: '/exports' },
      { ...label, method: 'get' },
      { ...label, parameter: { ...label.parameter, name: 'View' } },
      { ...label, parameter: { ...label.parameter, in: 'header' } },
      { ...label, oldMediaType: 'text/plain' },
      { ...label, newMediaType: 'text/csv' },
    ] as const) {
      expect(score([match(diagnostics, [wrong])]), JSON.stringify(wrong)).toEqual({
        truePositives: 0,
        extras: 1,
        misses: 1,
        precision: 0,
        recall: 0,
      });
    }
  });

  it('consumes each observation and label once regardless of order', () => {
    const item = corpus.cases.find(({ id }) => id === 'same-name-distinct-locations')!;
    const { diagnostics } = compareOpenApiParameterContentLoss(item.before, item.after);
    expect(diagnostics).toHaveLength(2);
    expect(match(diagnostics.toReversed(), item.expected).truePositives).toBe(2);
    const extra = match([...diagnostics, diagnostics[0]!], item.expected);
    expect(score([extra])).toEqual({
      truePositives: 2,
      extras: 1,
      misses: 0,
      precision: 2 / 3,
      recall: 1,
    });
    const missing = match(diagnostics, [...item.expected, item.expected[0]!]);
    expect(score([missing])).toEqual({
      truePositives: 2,
      extras: 0,
      misses: 1,
      precision: 1,
      recall: 2 / 3,
    });
  });
});
