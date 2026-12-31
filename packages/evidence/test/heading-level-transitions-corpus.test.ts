import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  evaluateAriaHeadingLevelContract,
  type AriaHeadingLevelContractInput,
  type AriaHeadingLevelDiagnostic,
} from '../src/aria-heading-level-contract.js';

type DiagnosticLabel = AriaHeadingLevelDiagnostic;
type CorpusCase = {
  id: string;
  before: AriaHeadingLevelContractInput['elements'];
  after: AriaHeadingLevelContractInput['elements'];
  expected: DiagnosticLabel[];
  expectedStatus?: 'complete' | 'incomplete';
  expectedIncompleteElements?: number;
};
type Corpus = {
  version: number;
  corpusId: string;
  scope: string;
  mapping: AriaHeadingLevelContractInput['mapping'];
  cases: CorpusCase[];
};
type Score = {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precision: number | null;
  recall: number | null;
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/heading-level-transitions-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function scoreOneToOne(
  actual: readonly DiagnosticLabel[],
  expected: readonly DiagnosticLabel[],
): Score {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(diagnostic));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.corpusId).toBe('heading-level-transitions-corpus-v1');
  expect(corpus.scope).toMatch(/synthetic normalized role observations/i);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
    'converted-heading-missing-level',
    'incomplete-inventory-with-definite-error',
    'invalid-explicit-level-tokens',
    'positive-level-above-six',
    'preserved-native-heading-level',
  ]);
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

function replay(corpus: Corpus, elements: CorpusCase['after']) {
  return evaluateAriaHeadingLevelContract({ mapping: corpus.mapping, elements });
}

describe('AccessFirst heading level transition corpus v1', () => {
  it('replays paired observations and scores exact diagnostics one to one', () => {
    const corpus = loadCorpus();
    const expectedAll: DiagnosticLabel[] = [];
    const actualAll: DiagnosticLabel[] = [];
    const cleanCaseIds: string[] = [];
    const incompleteCaseIds: string[] = [];

    for (const entry of corpus.cases) {
      const before = replay(corpus, entry.before);
      const after = replay(corpus, entry.after);
      expect(before.status, `${entry.id}: before status`).toBe('complete');
      expect(after.status, `${entry.id}: after status`).toBe(entry.expectedStatus ?? 'complete');
      expect(after.incompleteElements).toBe(entry.expectedIncompleteElements ?? 0);
      const measured = scoreOneToOne(after.diagnostics, entry.expected);
      expect(measured.falsePositives, `${entry.id}: spurious diagnostics`).toBe(0);
      expect(measured.falseNegatives, `${entry.id}: missed labels`).toBe(0);
      expectedAll.push(...entry.expected);
      actualAll.push(...after.diagnostics);
      if (after.status === 'incomplete') incompleteCaseIds.push(entry.id);
      if (entry.expected.length === 0 && after.status === 'complete') cleanCaseIds.push(entry.id);
    }

    const overall = scoreOneToOne(actualAll, expectedAll);
    console.info('heading-level-transitions-corpus-v1 scores', {
      overall,
      cleanCaseIds,
      incompleteCaseIds,
    });
    expect(cleanCaseIds).toEqual(['preserved-native-heading-level', 'positive-level-above-six']);
    expect(incompleteCaseIds).toEqual(['incomplete-inventory-with-definite-error']);
    expect(overall).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('keeps incomplete observations out of clean negatives and retains definite invalid findings', () => {
    const corpus = loadCorpus();
    const entry = corpus.cases.find(({ id }) => id === 'incomplete-inventory-with-definite-error')!;
    const result = replay(corpus, entry.after);
    expect(result.status).toBe('incomplete');
    expect(result.incompleteElements).toBe(2);
    expect(result.diagnostics).toEqual(entry.expected);
    expect(
      result.diagnostics.map(({ location, code }) => [location.path, location.line, code]),
    ).toEqual([['src/mixed.tsx', 34, 'invalid_aria_level']]);
  });

  it('fails exact scoring when an observation is missed or spuriously added', () => {
    const expected = loadCorpus().cases.find(
      ({ id }) => id === 'converted-heading-missing-level',
    )!.expected;
    const missedAndSpurious: DiagnosticLabel[] = [{ ...expected[0]!, role: 'presentation' }];
    expect(scoreOneToOne(missedAndSpurious, expected)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
  });
});
