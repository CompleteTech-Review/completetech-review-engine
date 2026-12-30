import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareOutputSchemas } from '../src/output-schema-delta.js';

type ChangeKind =
  'removed-required-property' | 'required-became-optional' | 'changed-primitive-type';
interface Label {
  fieldPath: string;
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
  cases: Case[];
}

const corpusPath = fileURLToPath(
  new URL('./fixtures/evaluation/model-guard-baseline-v1/corpus.json', import.meta.url),
);
const requiredCaseIds = [
  'required-field-became-optional',
  'corrected-revision-restores-contract',
  'multiple-contract-changes',
  'unchanged-contract',
  'unsupported-nested-schema',
];

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex(
      (label) =>
        label.fieldPath === observation.fieldPath && label.changeKind === observation.changeKind,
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

describe('ModelGuard output schema baseline corpus v1', () => {
  it('replays supported schema pairs and scores labeled changes one to one', () => {
    const corpus = loadCorpus();
    const expected: Label[] = [];
    const actual: Label[] = [];
    const uncertain: string[] = [];

    for (const item of corpus.cases) {
      const result = compareOutputSchemas(item.before, item.after);
      expect(result.status, item.id).toBe(item.expectedStatus ?? 'complete');
      if (result.status === 'inconclusive') {
        expect(result.diagnostics).toEqual([
          { code: 'inconclusive', evidenceLevel: 'model_inferred' },
        ]);
        expect(item.expected, `${item.id}: uncertain input cannot carry clean labels`).toEqual([]);
        uncertain.push(item.id);
        continue;
      }

      const observations: Label[] = result.diagnostics.map((diagnostic) => {
        if (!('property' in diagnostic))
          throw new Error('complete result has non-field diagnostic');
        return { fieldPath: diagnostic.property, changeKind: diagnostic.code };
      });
      const caseScore = score(item.expected, observations);
      expect(caseScore.falsePositives, `${item.id}: unexpected differences`).toBe(0);
      expect(caseScore.misses, `${item.id}: missing differences`).toBe(0);
      expected.push(...item.expected);
      actual.push(...observations);
    }

    const measured = score(expected, actual);
    console.info('supported output schema changes', measured);
    console.info('unsupported cases reported inconclusive', uncertain.length);
    expect(measured).toEqual({
      truePositives: 7,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(uncertain).toEqual(['unsupported-nested-schema']);
  });

  it('fails the match when an independently authored field label changes', () => {
    const item = loadCorpus().cases.find(
      (candidate) => candidate.id === 'required-field-became-optional',
    )!;
    const result = compareOutputSchemas(item.before, item.after);
    const observations = result.diagnostics.map((diagnostic) => {
      if (!('property' in diagnostic)) throw new Error('expected supported change');
      return { fieldPath: diagnostic.property, changeKind: diagnostic.code };
    });
    const changedLabel = [{ ...item.expected[0]!, fieldPath: 'wrongField' }];
    expect(score(changedLabel, observations)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
