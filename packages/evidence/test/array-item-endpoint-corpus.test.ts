import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareModelArrayItemBounds } from '../src/model-array-item-bounds.js';

type Direction = 'minimum' | 'maximum';
interface Label {
  propertyPath: string[];
  direction: Direction;
  beforeValue?: number;
  beforeExclusive?: boolean;
  afterValue: number;
  afterExclusive: boolean;
}
interface Case {
  id: string;
  before: unknown;
  after: unknown;
  expected: Label[];
  expectedStatus?: 'complete' | 'inconclusive';
}
interface Corpus {
  version: number;
  cases: Case[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/array-item-endpoint-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredCaseIds = [
  'same-leaf-sibling-arrays-tighten-one-relax-another',
  'equal-endpoints-become-exclusive',
  'new-item-limit',
  'corrected-revision-relaxes-item-bounds',
  'length-only-change',
  'unsupported-tuple-unavailable-evidence',
  'contradictory-interval-unavailable-evidence',
];

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex(
      (label) => JSON.stringify(label) === JSON.stringify(observation),
    );
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map((item) => item.id).sort()).toEqual([...requiredCaseIds].sort());
  expect(new Set(corpus.cases.map((item) => item.id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('ModelGuard array item endpoints corpus v1', () => {
  it('replays the exact case inventory and scores supported observations one to one', () => {
    const corpus = loadCorpus();
    const expected: Label[] = [];
    const actual: Label[] = [];
    const unavailable: string[] = [];
    const clean: string[] = [];

    for (const item of corpus.cases) {
      const result = compareModelArrayItemBounds(item.before, item.after);
      expect(result.status, item.id).toBe(item.expectedStatus ?? 'complete');
      expect(result.evidenceLevel, item.id).toBe('model_inferred');
      if (result.status === 'inconclusive') {
        expect(result.diagnostics).toEqual([
          { code: 'inconclusive', evidenceLevel: 'model_inferred' },
        ]);
        expect(item.expected, `${item.id}: unavailable evidence has no score labels`).toEqual([]);
        unavailable.push(item.id);
        continue;
      }

      const observations: Label[] = result.diagnostics.map((diagnostic) => {
        if (!('path' in diagnostic)) throw new Error('complete result has an unscored diagnostic');
        expect(diagnostic.evidenceLevel).toBe('model_inferred');
        const direction = diagnostic.code === 'tightened-minimum' ? 'minimum' : 'maximum';
        return {
          propertyPath: [...diagnostic.path],
          direction,
          ...(diagnostic.beforeBound === undefined
            ? {}
            : {
                beforeValue: diagnostic.beforeBound.value,
                beforeExclusive: diagnostic.beforeBound.exclusive,
              }),
          afterValue: diagnostic.afterBound.value,
          afterExclusive: diagnostic.afterBound.exclusive,
        };
      });
      const caseScore = score(item.expected, observations);
      expect(caseScore.falsePositives, `${item.id}: unexpected bounds`).toBe(0);
      expect(caseScore.misses, `${item.id}: missing bounds`).toBe(0);
      if (item.expected.length === 0) clean.push(item.id);
      expected.push(...item.expected);
      actual.push(...observations);
    }

    const measured = score(expected, actual);
    console.info('supported array item endpoint observations', measured);
    console.info('supported clean cases', clean);
    console.info('unavailable evidence cases', unavailable);
    expect(measured).toEqual({
      truePositives: 5,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(clean).toEqual(['corrected-revision-relaxes-item-bounds', 'length-only-change']);
    expect(unavailable).toEqual([
      'unsupported-tuple-unavailable-evidence',
      'contradictory-interval-unavailable-evidence',
    ]);
  });

  it('scores a deliberately wrong label as both an extra and a miss', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find((candidate) => candidate.id === requiredCaseIds[0]);
    if (!item) throw new Error('sibling array case is missing');
    const result = compareModelArrayItemBounds(item.before, item.after);
    const observations: Label[] = result.diagnostics.map((diagnostic) => {
      if (!('path' in diagnostic)) throw new Error('complete result has an unscored diagnostic');
      return {
        propertyPath: [...diagnostic.path],
        direction: diagnostic.code === 'tightened-minimum' ? 'minimum' : 'maximum',
        ...(diagnostic.beforeBound === undefined
          ? {}
          : {
              beforeValue: diagnostic.beforeBound.value,
              beforeExclusive: diagnostic.beforeBound.exclusive,
            }),
        afterValue: diagnostic.afterBound.value,
        afterExclusive: diagnostic.afterBound.exclusive,
      };
    });
    const wrongLabels = item.expected.map((label, index) =>
      index === 0 ? { ...label, propertyPath: ['secondary', 'samples', '$item'] } : label,
    );
    expect(score(wrongLabels, observations)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
