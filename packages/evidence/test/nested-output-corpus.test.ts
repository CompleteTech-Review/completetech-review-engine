import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareModelNestedOutputSchemas } from '../src/model-nested-output-schema.js';
import { compareOutputSchemas } from '../src/output-schema-delta.js';

type ChangeKind =
  'removed-required-property' | 'required-became-optional' | 'changed-primitive-type';
interface Label {
  path: string[];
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
  new URL('../../../fixtures/evaluation/nested-output-corpus-v1/corpus.json', import.meta.url),
);
const requiredCaseIds = [
  'missing-required-child',
  'field-becomes-optional',
  'primitive-type-change',
  'same-leaf-names-and-literal-dotted-key',
  'corrected-schema-pair',
  'unsupported-composition-with-supported-looking-delta',
];

function sameLabel(a: Label, b: Label): boolean {
  return (
    a.changeKind === b.changeKind &&
    a.path.length === b.path.length &&
    a.path.every((segment, index) => segment === b.path[index])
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
  expect(corpus.cases.map((item) => item.id).sort()).toEqual([...requiredCaseIds].sort());
  expect(new Set(corpus.cases.map((item) => item.id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('ModelGuard nested output schema corpus v1', () => {
  it('replays exact segment labels and excludes unavailable composition cases from scores', () => {
    const corpus = loadCorpus();
    const expected: Label[] = [];
    const actual: Label[] = [];
    const unavailable: string[] = [];

    for (const item of corpus.cases) {
      const result = compareModelNestedOutputSchemas(item.before, item.after);
      expect(result.status, item.id).toBe(item.expectedStatus ?? 'complete');
      if (result.status === 'inconclusive') {
        expect(result.diagnostics, item.id).toEqual([
          { code: 'inconclusive', evidenceLevel: 'model_inferred' },
        ]);
        expect(item.expected, `${item.id}: unavailable input cannot carry labels`).toEqual([]);
        unavailable.push(item.id);
        continue;
      }

      const observations: Label[] = result.diagnostics.map((diagnostic) => {
        if (!('path' in diagnostic)) throw new Error('complete result has non-field diagnostic');
        return { path: [...diagnostic.path], changeKind: diagnostic.code };
      });
      const caseScore = score(item.expected, observations);
      expect(caseScore.falsePositives, `${item.id}: unexpected differences`).toBe(0);
      expect(caseScore.misses, `${item.id}: missing differences`).toBe(0);
      expected.push(...item.expected);
      actual.push(...observations);
    }

    const measured = score(expected, actual);
    console.info('supported nested schema precision', measured.precision);
    console.info('supported nested schema recall', measured.recall);
    console.info('unavailable cases', unavailable);
    expect(measured).toEqual({
      truePositives: 7,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unavailable).toEqual(['unsupported-composition-with-supported-looking-delta']);
  });

  it('shows that a wrong path label fails one-to-one matching', () => {
    const item = loadCorpus().cases.find((candidate) => candidate.id === 'field-becomes-optional')!;
    const result = compareModelNestedOutputSchemas(item.before, item.after);
    const observations = result.diagnostics.map((diagnostic) => {
      if (!('path' in diagnostic)) throw new Error('expected supported change');
      return { path: [...diagnostic.path], changeKind: diagnostic.code };
    });
    const wrongLabel = [{ ...item.expected[0]!, path: ['account.id'] }];
    expect(score(wrongLabel, observations)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });

  it('keeps the original flat comparator inconclusive for nested objects', () => {
    const item = loadCorpus().cases.find((candidate) => candidate.id === 'missing-required-child')!;
    expect(compareOutputSchemas(item.before, item.after)).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });
  });
});
