import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  validateTokenThemeTypeParity,
  type TokenThemeTypeParityInput,
  type TokenThemeTypeParityDiagnostic,
} from '../src/token-theme-type-parity.js';

type DiagnosticLabel = Omit<
  TokenThemeTypeParityDiagnostic,
  'evidenceLevel' | 'visualTestingClaimed'
>;
type UnavailableLabel = {
  theme: string;
  file: string;
  line: number;
  key: string;
  reason: 'missing-reference';
};
interface CorpusCase extends TokenThemeTypeParityInput {
  id: string;
  expected: DiagnosticLabel[];
  unavailable: UnavailableLabel[];
}
interface Corpus {
  version: number;
  cases: CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/theme-type-resolution-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredCaseIds = ['single-theme-mismatch-and-unresolved-chain', 'corrected-revision'];

function sameDiagnostic(left: DiagnosticLabel, right: TokenThemeTypeParityDiagnostic): boolean {
  return (
    JSON.stringify(left) ===
    JSON.stringify({
      code: right.code,
      referenceTheme: right.referenceTheme,
      ...(right.referenceThemeFile !== undefined
        ? { referenceThemeFile: right.referenceThemeFile }
        : {}),
      theme: right.theme,
      ...(right.themeFile !== undefined ? { themeFile: right.themeFile } : {}),
      file: right.file,
      line: right.line,
      key: right.key,
      ...(right.reference !== undefined ? { reference: right.reference } : {}),
      ...(right.referenceTerminalKey !== undefined
        ? { referenceTerminalKey: right.referenceTerminalKey }
        : {}),
      ...(right.terminalKey !== undefined ? { terminalKey: right.terminalKey } : {}),
      ...(right.referenceType !== undefined ? { referenceType: right.referenceType } : {}),
      ...(right.actualType !== undefined ? { actualType: right.actualType } : {}),
      ...(right.reason !== undefined ? { reason: right.reason } : {}),
    })
  );
}

function score(
  expected: readonly DiagnosticLabel[],
  actual: readonly TokenThemeTypeParityDiagnostic[],
) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => sameDiagnostic(label, observation));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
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

describe('token theme type resolution corpus v1', () => {
  it('matches pinned per-theme usage identities and scores unavailable chains separately', () => {
    const corpus = loadCorpus();
    const expected: DiagnosticLabel[] = [];
    const actual: TokenThemeTypeParityDiagnostic[] = [];
    const unavailable: UnavailableLabel[] = [];

    for (const item of corpus.cases) {
      const result = validateTokenThemeTypeParity(item);
      const caseScore = score(
        item.expected,
        result.diagnostics.filter(({ code }) => code === 'type-mismatch'),
      );
      expect(caseScore.falsePositives, `${item.id}: unexpected mismatches`).toBe(0);
      expect(caseScore.misses, `${item.id}: missing mismatches`).toBe(0);
      expected.push(...item.expected);
      actual.push(...result.diagnostics.filter(({ code }) => code === 'type-mismatch'));
      unavailable.push(...item.unavailable);
      for (const label of item.unavailable) {
        expect(result.diagnostics).toContainEqual(
          expect.objectContaining({
            code: 'unknown-parity',
            theme: label.theme,
            file: label.file,
            line: label.line,
            key: label.key,
            reason: label.reason,
          }),
        );
      }
    }

    expect(score(expected, actual)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unavailable).toHaveLength(1);
  });

  it('reports both a miss and an extra for a deliberately wrong independent label', () => {
    const item = loadCorpus().cases.find(
      ({ id }) => id === 'single-theme-mismatch-and-unresolved-chain',
    )!;
    const actual = validateTokenThemeTypeParity(item).diagnostics.filter(
      ({ code }) => code === 'type-mismatch',
    );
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
