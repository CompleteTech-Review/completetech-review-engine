import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareModelNumericOutputBounds } from '../src/model-numeric-output-bounds.js';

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
  new URL('./fixtures/evaluation/numeric-endpoints-corpus-v1/corpus.json', import.meta.url),
);
const requiredCaseIds = [
  'equal-inclusive-to-exclusive',
  'tighten-negative-interval-both-ends',
  'new-zero-lower-limit',
  'widening-is-clean',
  'same-leaf-name-distinct-siblings',
  'unsupported-schema-unavailable-evidence',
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

describe('ModelGuard numeric output endpoints corpus v1', () => {
  it('replays the exact case inventory and scores supported observations one to one', () => {
    const corpus = loadCorpus();
    const expected: Label[] = [];
    const actual: Label[] = [];
    const unavailable: string[] = [];
    const clean: string[] = [];

    for (const item of corpus.cases) {
      const result = compareModelNumericOutputBounds(item.before, item.after);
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
    console.info('supported numeric endpoint observations', measured);
    console.info('supported clean cases', clean);
    console.info('unavailable evidence cases', unavailable);
    expect(measured).toEqual({
      truePositives: 7,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(clean).toEqual(['widening-is-clean']);
    expect(unavailable).toEqual(['unsupported-schema-unavailable-evidence']);
  });

  it('does not let a duplicate observation satisfy two independently labeled endpoints', () => {
    const duplicateLabel: Label = {
      propertyPath: ['limits', 'ratio'],
      direction: 'minimum',
      beforeValue: 0,
      beforeExclusive: false,
      afterValue: 0,
      afterExclusive: true,
    };
    expect(score([duplicateLabel, duplicateLabel], [duplicateLabel])).toEqual({
      truePositives: 1,
      falsePositives: 0,
      misses: 1,
      precision: 1,
      recall: 0.5,
    });
  });
});
