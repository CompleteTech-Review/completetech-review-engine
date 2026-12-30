import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareModelRequiredDependencies } from '../src/model-required-dependencies.js';

type ChangeKind = 'added-required-dependency' | 'removed-required-dependency';
interface Label {
  path: string[];
  trigger: string;
  companion: string;
  changeKind: ChangeKind;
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
  provenance: string;
  cases: Case[];
}

const corpusPath = fileURLToPath(
  new URL('./fixtures/evaluation/dependent-required-corpus-v1/corpus.json', import.meta.url),
);
const requiredCaseIds = [
  'seeded-nested-sibling-transition-001',
  'corrected-nested-sibling-transition-002',
  'independent-clean-revision-003',
  'unchanged-retained-declarations-004',
  'unsupported-composition-005',
];

function sameLabel(left: Label, right: Label): boolean {
  return (
    JSON.stringify(left.path) === JSON.stringify(right.path) &&
    left.trigger === right.trigger &&
    left.companion === right.companion &&
    left.changeKind === right.changeKind
  );
}

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => sameLabel(label, observation));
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
  expect(corpus.provenance).toBe('independently-authored-synthetic');
  expect(corpus.cases.map((item) => item.id).sort()).toEqual([...requiredCaseIds].sort());
  expect(new Set(corpus.cases.map((item) => item.id)).size).toBe(corpus.cases.length);
  return corpus;
}

function observe(item: Case): Label[] {
  const result = compareModelRequiredDependencies(item.before, item.after);
  expect(result.evidenceLevel, `${item.id}: result evidence ceiling`).toBe('model_inferred');
  expect(
    result.diagnostics.every((diagnostic) => diagnostic.evidenceLevel === 'model_inferred'),
  ).toBe(true);
  expect(result.status, item.id).toBe(item.expectedStatus ?? 'complete');
  if (result.status === 'inconclusive') {
    expect(result.diagnostics).toEqual([{ code: 'inconclusive', evidenceLevel: 'model_inferred' }]);
    expect(item.expected, `${item.id}: unsupported input cannot carry clean labels`).toEqual([]);
    return [];
  }

  return result.diagnostics.map((diagnostic) => {
    if (!('path' in diagnostic)) throw new Error('complete result has non-edge diagnostic');
    return {
      path: [...diagnostic.path],
      trigger: diagnostic.trigger,
      companion: diagnostic.requiredProperty,
      changeKind: diagnostic.code,
    };
  });
}

describe('ModelGuard dependentRequired corpus v1', () => {
  it('replays supported nested edge changes and scores labels one to one', () => {
    const corpus = loadCorpus();
    const expected: Label[] = [];
    const actual: Label[] = [];
    const unscored: string[] = [];

    for (const item of corpus.cases) {
      const observations = observe(item);
      if ((item.expectedStatus ?? 'complete') === 'inconclusive') {
        unscored.push(item.id);
        continue;
      }
      const caseScore = score(item.expected, observations);
      expect(caseScore.falsePositives, `${item.id}: unexpected edge changes`).toBe(0);
      expect(caseScore.misses, `${item.id}: missing edge changes`).toBe(0);
      expected.push(...item.expected);
      actual.push(...observations);
    }

    const measured = score(expected, actual);
    console.info('supported dependentRequired edge changes', measured);
    console.info('unscored inconclusive cases', unscored.length);
    expect(measured).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unscored).toEqual(['unsupported-composition-005']);
  });

  it('fails one-to-one matching when an independently authored edge label is perturbed', () => {
    const item = loadCorpus().cases.find(
      (candidate) => candidate.id === 'seeded-nested-sibling-transition-001',
    )!;
    const observations = observe(item);
    const changedLabels = item.expected.map((label, index) =>
      index === 0 ? { ...label, path: ['otherSibling'] } : label,
    );
    expect(score(changedLabels, observations)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
