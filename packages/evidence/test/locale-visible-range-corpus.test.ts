import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  detectHardcodedVisibleText,
  type HardcodedTextDiagnostic,
  type LocaleHardcodedTextInput,
  type LocaleHardcodedTextResult,
  type UnresolvedTextObservation,
} from '../src/locale-hardcoded-text.js';

interface ExpectedResult {
  diagnostics: HardcodedTextDiagnostic[];
  unresolved: UnresolvedTextObservation[];
}

interface CorpusCase {
  id: string;
  changedFiles: LocaleHardcodedTextInput['changedFiles'];
  observations: LocaleHardcodedTextInput['observations'];
  expected: ExpectedResult;
}

interface Corpus {
  schemaVersion: number;
  corpusId: string;
  cases: CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/locale-visible-range-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredCaseIds = ['adjacent-edit-label-fix-and-context', 'same-edit-repartitioned'];
const marker = 'MarkerLocaleSecret';

function key(value: HardcodedTextDiagnostic | UnresolvedTextObservation): string {
  return JSON.stringify(value);
}

function score(
  expected: readonly (HardcodedTextDiagnostic | UnresolvedTextObservation)[],
  actual: readonly (HardcodedTextDiagnostic | UnresolvedTextObservation)[],
) {
  const remaining = expected.map(key);
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(key(observation));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('locale-visible-range-corpus-v1');
  const ids = corpus.cases.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...requiredCaseIds].sort());
  return corpus;
}

function detect(item: CorpusCase): LocaleHardcodedTextResult {
  return detectHardcodedVisibleText({
    changedFiles: item.changedFiles,
    observations: item.observations,
  });
}

describe('LocaleGuard visible changed-range corpus v1', () => {
  it('matches independent exact labels and scores confirmed and unresolved observations separately', () => {
    const corpus = loadCorpus();
    const main = corpus.cases.find(({ id }) => id === 'adjacent-edit-label-fix-and-context')!;
    const result = detect(main);

    expect(result.diagnostics).toEqual(main.expected.diagnostics);
    expect(result.unresolved).toEqual(main.expected.unresolved);
    const allExpectedDiagnostics = corpus.cases.flatMap(({ expected }) => expected.diagnostics);
    const allExpectedUnresolved = corpus.cases.flatMap(({ expected }) => expected.unresolved);
    const allActual = corpus.cases.map(detect);
    expect(
      score(
        allExpectedDiagnostics,
        allActual.flatMap(({ diagnostics }) => diagnostics),
      ),
    ).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 4,
      recallDenominator: 4,
      precision: 1,
      recall: 1,
    });
    expect(
      score(
        allExpectedUnresolved,
        allActual.flatMap(({ unresolved }) => unresolved),
      ),
    ).toEqual({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 1,
      recall: 1,
    });
    expect(JSON.stringify(result)).not.toContain(marker);
  });

  it('attributes the same literals across equivalent contiguous changed-line partitions', () => {
    const corpus = loadCorpus();
    const original = detect(
      corpus.cases.find(({ id }) => id === 'adjacent-edit-label-fix-and-context')!,
    );
    const repartitioned = detect(corpus.cases.find(({ id }) => id === 'same-edit-repartitioned')!);
    expect(repartitioned.diagnostics).toEqual(original.diagnostics);
    expect(repartitioned.unresolved).toEqual([]);
  });

  it('scores wrong labels and duplicate observations as errors', () => {
    const item = loadCorpus().cases.find(({ id }) => id === 'adjacent-edit-label-fix-and-context')!;
    const actual = detect(item).diagnostics;
    expect(score(item.expected.diagnostics, [...actual, ...actual])).toMatchObject({
      truePositives: 2,
      falsePositives: 2,
      falseNegatives: 0,
      precision: 0.5,
    });
    const wrong = [
      { ...item.expected.diagnostics[0]!, code: 'hardcoded-accessible-label' as const },
    ];
    expect(score(wrong, actual)).toMatchObject({
      truePositives: 0,
      falsePositives: 2,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
  });
});
