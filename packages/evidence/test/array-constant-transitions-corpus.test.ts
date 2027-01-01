import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareModelArrayItemConstant } from '../src/model-array-item-constant.js';

type ChangeKind = 'constant-added' | 'constant-removed' | 'constant-replaced';
interface Label {
  path: string;
  kind: ChangeKind;
}
interface Case {
  id: string;
  class: 'seeded' | 'clean' | 'inconclusive';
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
    './fixtures/evaluation/array-constant-transitions-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const expectedCaseIds = [
  'two-path-constant-swap',
  'false-zero-null-additions-and-removals',
  'escaped-nested-property-names',
  'unchanged-clean-schema',
  'retained-array-item-type-change',
];
const canary = 'MODEL_ARRAY_ITEM_CONSTANT_SYNTHETIC_CANARY_7f2c91';

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex(
      (label) => label.path === observation.path && label.kind === observation.kind,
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
  expect(corpus.cases.map((item) => item.id).sort()).toEqual([...expectedCaseIds].sort());
  expect(new Set(corpus.cases.map((item) => item.id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('ModelGuard nested array item constant transitions corpus v1', () => {
  it('replays hand-labeled seeded and clean cases with exact per-case attribution', () => {
    const corpus = loadCorpus();
    const expected: Label[] = [];
    const actual: Label[] = [];
    const inconclusive: string[] = [];
    const classes = new Map(corpus.cases.map((item) => [item.id, item.class]));

    for (const item of corpus.cases) {
      const result = compareModelArrayItemConstant(item.before, item.after);
      expect(result.status, item.id).toBe(item.expectedStatus ?? 'complete');
      expect(
        JSON.stringify(result),
        `${item.id}: diagnostics must not expose constants`,
      ).not.toContain(canary);
      if (result.status === 'inconclusive') {
        expect(result.diagnostics).toEqual([
          { kind: 'inconclusive', evidenceLevel: 'model_inferred' },
        ]);
        expect(item.expected, `${item.id}: inconclusive inputs cannot carry clean labels`).toEqual(
          [],
        );
        expect(item.class).toBe('inconclusive');
        inconclusive.push(item.id);
        continue;
      }

      expect(item.class).not.toBe('inconclusive');
      const observations: Label[] = result.diagnostics.map((diagnostic) => {
        if (!('path' in diagnostic)) throw new Error('complete result has non-path diagnostic');
        return { path: diagnostic.path, kind: diagnostic.kind };
      });
      const caseScore = score(item.expected, observations);
      expect(caseScore.falsePositives, `${item.id}: unexpected changes`).toBe(0);
      expect(caseScore.misses, `${item.id}: missing changes`).toBe(0);
      expected.push(...item.expected);
      actual.push(...observations);
    }

    const measured = score(expected, actual);
    const seeded = corpus.cases.filter((item) => item.class === 'seeded');
    const clean = corpus.cases.filter((item) => item.class === 'clean');
    expect(seeded.length).toBe(3);
    expect(clean.length).toBe(1);
    expect(classes.get('unchanged-clean-schema')).toBe('clean');
    console.info('supported array item constant changes', measured);
    console.info('seeded cases', seeded.length, 'clean cases', clean.length);
    console.info('inconclusive cases reported separately', inconclusive.length);
    expect(measured).toEqual({
      truePositives: 9,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(inconclusive).toEqual(['retained-array-item-type-change']);
  });

  it('scores a perturbed expected label as a mismatch', () => {
    const item = loadCorpus().cases.find(
      (candidate) => candidate.id === 'escaped-nested-property-names',
    )!;
    const result = compareModelArrayItemConstant(item.before, item.after);
    const observations = result.diagnostics.map((diagnostic) => {
      if (!('path' in diagnostic)) throw new Error('expected supported change');
      return { path: diagnostic.path, kind: diagnostic.kind };
    });
    const changedLabel = [{ ...item.expected[0]!, path: '/wrong/$item' }];
    expect(score(changedLabel, observations)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
