import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareLoopQueryParameterReuse,
  LOOP_QUERY_PARAMETER_REUSE_VERSION,
  type LoopQueryParameterReuseDiagnostic as Diagnostic,
  type LoopQueryParameterReuseInput,
} from '../src/loop-query-parameter-reuse.js';

type CorpusCase = {
  id: string;
  category: 'scored' | 'inconclusive';
  input: LoopQueryParameterReuseInput;
  expected: Diagnostic[];
};

const path = new URL(
  '../../../fixtures/evaluation/loop-argument-dependency-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as { version: number; cases: CorpusCase[] };
const expectedIds = [
  'inner-dependency-lost',
  'outer-dependency-lost',
  'both-dependencies-lost',
  'another-argument-still-varies',
  'single-iteration-inner-loop',
  'intervening-write',
  'moved-query-sites',
  'incomplete-before-dependencies',
  'incomplete-after-dependencies',
];

function score(expected: readonly Diagnostic[], actual: readonly Diagnostic[]) {
  const remaining = [...expected];
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, diagnostic));
    if (index >= 0) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('PerfLens loop argument dependency corpus v1', () => {
  it('requires the complete set of unique case IDs', () => {
    expect(corpus.version).toBe(1);
    const ids = corpus.cases.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.sort()).toEqual([...expectedIds].sort());
  });

  it('scores complete cases one to one and accounts for unavailable evidence separately', () => {
    const expected: Diagnostic[] = [];
    const actual: Diagnostic[] = [];
    let unavailable = 0;
    for (const item of corpus.cases) {
      const snapshot = structuredClone(item.input);
      const result = compareLoopQueryParameterReuse(item.input);
      expect(item.input, item.id).toEqual(snapshot);
      expect(result.validatorVersion, item.id).toBe(LOOP_QUERY_PARAMETER_REUSE_VERSION);
      expect(result.evidenceLevel, item.id).toBe('model_inferred');

      if (item.category === 'inconclusive') {
        expect(result.status, item.id).toBe('inconclusive');
        expect(item.expected, item.id).toEqual([{ code: 'inconclusive' }]);
        expect(result.diagnostics, item.id).toStrictEqual(item.expected);
        unavailable++;
        continue;
      }

      expect(item.category, item.id).toBe('scored');
      expect(result.status, item.id).toBe('complete');
      // Match within each case first so an extra cannot cancel another case's miss.
      expect(score(item.expected, result.diagnostics), item.id).toMatchObject({
        extras: 0,
        misses: 0,
      });
      expected.push(...item.expected);
      actual.push(...result.diagnostics);
    }

    expect(unavailable).toBe(2);
    expect(score(expected, actual)).toEqual({
      truePositives: 6,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('preserves diagnostics when sites, loops and arguments change order', () => {
    for (const { id, input, expected } of corpus.cases) {
      const reordered = {
        ...input,
        after: {
          ...input.after,
          sites: input.after.sites.toReversed().map((site) => ({
            ...site,
            loops: site.loops.toReversed(),
            arguments: site.arguments?.toReversed() ?? null,
          })),
        },
      };
      const baseline = compareLoopQueryParameterReuse(input);
      const result = compareLoopQueryParameterReuse(reordered);
      expect(result, id).toEqual(baseline);
      expect(score(expected, result.diagnostics), id).toEqual(
        score(expected, baseline.diagnostics),
      );
    }
  });

  it.each(['functionIdentity', 'queryIdentity', 'siteIdentity', 'loopIdentity'])(
    'counts a wrong %s as one miss and one extra',
    (field) => {
      const item = corpus.cases.find(({ id }) => id === 'inner-dependency-lost')!;
      const wrongLabel = { ...item.expected[0]!, [field]: 'other' };
      const { diagnostics } = compareLoopQueryParameterReuse(item.input);
      expect(score([wrongLabel], diagnostics)).toEqual({
        truePositives: 0,
        extras: 1,
        misses: 1,
        precision: 0,
        recall: 0,
      });
    },
  );

  it('cannot credit a duplicate output for the other loop at the same site', () => {
    const item = corpus.cases.find(({ id }) => id === 'both-dependencies-lost')!;
    const { diagnostics } = compareLoopQueryParameterReuse(item.input);
    expect(score(item.expected, [diagnostics[0]!, diagnostics[0]!])).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
