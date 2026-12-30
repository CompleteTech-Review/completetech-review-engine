import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareDesignTokenTypes,
  type DesignTokenTypeDeltaInput,
} from '../src/design-token-type-delta.js';

type Diagnostic = {
  code: 'type-mismatch-introduced';
  theme: string;
  themeFile: string;
  file: string;
  line: number;
  key: string;
  beforeTerminalKey: string;
  afterTerminalKey: string;
  expectedType: string;
  beforeType: string;
  afterType: string;
};
type Unavailable = {
  theme: string;
  file: string;
  line: number;
  key: string;
  reason: 'before-terminal-type-absent' | 'after-terminal-type-absent' | 'theme-incomplete';
};
interface CorpusCase extends DesignTokenTypeDeltaInput {
  id: string;
  expected: Diagnostic[];
  unavailable: Unavailable[];
}
interface Corpus {
  version: number;
  cases: CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/design-type-corpus-v1/corpus.json', import.meta.url),
);
const requiredCaseIds = [
  'aliased-type-regressions-and-independent-themes',
  'corrected-head-restores-expected-type',
  'missing-terminal-type-evidence',
  'incomplete-theme-inventory',
  'stable-existing-mismatch',
];

function sameDiagnostic(left: Diagnostic, right: Diagnostic): boolean {
  return (
    left.code === right.code &&
    left.theme === right.theme &&
    left.themeFile === right.themeFile &&
    left.file === right.file &&
    left.line === right.line &&
    left.key === right.key &&
    left.beforeTerminalKey === right.beforeTerminalKey &&
    left.afterTerminalKey === right.afterTerminalKey &&
    left.expectedType === right.expectedType &&
    left.beforeType === right.beforeType &&
    left.afterType === right.afterType
  );
}

function score(expected: readonly Diagnostic[], actual: readonly Diagnostic[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => sameDiagnostic(label, observation));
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

describe('VisualGuard design token type corpus v1', () => {
  it('matches complete diagnostic identities and reports uncertainty separately', () => {
    const corpus = loadCorpus();
    const expected: Diagnostic[] = [];
    const actual: Diagnostic[] = [];
    const unavailable: Unavailable[] = [];

    for (const item of corpus.cases) {
      const result = compareDesignTokenTypes(item);
      const observations = result.diagnostics;
      const caseScore = score(item.expected, observations);
      expect(caseScore.falsePositives, `${item.id}: unexpected diagnostics`).toBe(0);
      expect(caseScore.misses, `${item.id}: missing diagnostics`).toBe(0);
      expected.push(...item.expected);
      actual.push(...observations);
      unavailable.push(...item.unavailable);
      for (const label of item.unavailable) {
        expect(
          observations.some(
            (diagnostic) =>
              diagnostic.theme === label.theme &&
              diagnostic.file === label.file &&
              diagnostic.line === label.line &&
              diagnostic.key === label.key,
          ),
          `${item.id}: unavailable evidence must not become a mismatch diagnostic`,
        ).toBe(false);
      }
    }

    const measured = score(expected, actual);
    console.info('supported design token mismatches', measured);
    console.info('unavailable usage evidence labels', unavailable.length);
    expect(measured).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unavailable).toHaveLength(3);
  });

  it('fails one-to-one identity matching when an independently authored key label changes', () => {
    const item = loadCorpus().cases.find(
      (candidate) => candidate.id === 'aliased-type-regressions-and-independent-themes',
    )!;
    const actual = compareDesignTokenTypes(item).diagnostics;
    const wrongLabel = [{ ...item.expected[0]!, key: 'wrong-token' }];
    expect(score(wrongLabel, actual)).toEqual({
      truePositives: 0,
      falsePositives: 2,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
