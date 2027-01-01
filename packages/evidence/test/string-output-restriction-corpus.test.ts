import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareModelStringOutputBounds } from '../src/model-string-output-bounds.js';

type Direction = 'minimum' | 'maximum';
interface Label {
  property: string;
  direction: Direction;
  beforeLimit: number | null;
  afterLimit: number;
}
interface CorpusCase {
  id: string;
  before: unknown;
  after: unknown;
  expected: Label[];
  expectedStatus?: 'complete' | 'inconclusive';
}
interface Corpus {
  version: number;
  cases: CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/string-output-restriction-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredCaseIds = [
  'unbounded-maximum-becomes-finite',
  'omitted-minimum-becomes-positive',
  'both-ends-tighten',
  'tightening-with-relaxation-on-another-property',
  'removed-property-and-clean-reordering',
  'unsupported-composed-schema-is-inconclusive',
  'invalid-limit-suppresses-other-measurable-edit',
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
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredCaseIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('ModelGuard string output restriction corpus v1', () => {
  it('replays exact independently authored labels one to one', () => {
    const corpus = loadCorpus();
    const expected: Label[] = [];
    const actual: Label[] = [];
    const inconclusive: string[] = [];
    const clean: string[] = [];

    for (const item of corpus.cases) {
      const result = compareModelStringOutputBounds(item.before, item.after);
      expect(result.status, item.id).toBe(item.expectedStatus ?? 'complete');
      expect(result.evidenceLevel, item.id).toBe('model_inferred');
      if (result.status === 'inconclusive') {
        expect(result.diagnostics).toEqual([
          { code: 'inconclusive', evidenceLevel: 'model_inferred' },
        ]);
        expect(item.expected, `${item.id}: inconclusive comparison is not scored`).toEqual([]);
        inconclusive.push(item.id);
        continue;
      }

      const observations: Label[] = result.diagnostics.map((diagnostic) => {
        if (!('property' in diagnostic))
          throw new Error('complete result has an unscored diagnostic');
        return {
          property: diagnostic.property,
          direction: diagnostic.code === 'increased-min-length' ? 'minimum' : 'maximum',
          beforeLimit: diagnostic.beforeLimit,
          afterLimit: diagnostic.afterLimit,
        };
      });
      const caseScore = score(item.expected, observations);
      expect(caseScore.falsePositives, `${item.id}: unexpected restrictions`).toBe(0);
      expect(caseScore.misses, `${item.id}: missing restrictions`).toBe(0);
      if (item.expected.length === 0) clean.push(item.id);
      expected.push(...item.expected);
      actual.push(...observations);
    }

    const measured = score(expected, actual);
    console.info('string output restrictions', measured);
    console.info('supported clean cases', clean);
    console.info('inconclusive cases excluded from scoring', inconclusive);
    expect(measured).toEqual({
      truePositives: 5,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(clean).toEqual(['removed-property-and-clean-reordering']);
    expect(inconclusive).toEqual([
      'unsupported-composed-schema-is-inconclusive',
      'invalid-limit-suppresses-other-measurable-edit',
    ]);
  });

  it('detects a deliberately wrong property, direction, or exact limit label', () => {
    const item = loadCorpus().cases.find(({ id }) => id === 'both-ends-tighten')!;
    const observations = compareModelStringOutputBounds(item.before, item.after).diagnostics.map(
      (diagnostic) => {
        if (!('property' in diagnostic)) throw new Error('expected bounded observation');
        return {
          property: diagnostic.property,
          direction: diagnostic.code === 'increased-min-length' ? 'minimum' : 'maximum',
          beforeLimit: diagnostic.beforeLimit,
          afterLimit: diagnostic.afterLimit,
        } as Label;
      },
    );
    const incorrect = item.expected.map((label) => ({
      ...label,
      afterLimit: label.afterLimit + 1,
    }));
    expect(score(incorrect, observations)).toEqual({
      truePositives: 0,
      falsePositives: 2,
      misses: 2,
      precision: 0,
      recall: 0,
    });
  });
});
