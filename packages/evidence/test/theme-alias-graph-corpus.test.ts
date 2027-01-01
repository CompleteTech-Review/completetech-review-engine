import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareTokenAliasCycles,
  TOKEN_ALIAS_CYCLES_VERSION,
  type TokenAliasCycleDiagnostic,
  type TokenAliasCycleInput,
} from '../src/token-alias-cycles.js';

interface UnknownLabel {
  readonly theme: string;
  readonly reason: 'before-theme-incomplete' | 'after-theme-incomplete' | 'both-themes-incomplete';
  readonly note: string;
}

interface CorpusCase extends TokenAliasCycleInput {
  readonly id: string;
  readonly description: string;
  readonly category: 'determinate' | 'unknown';
  readonly expected: readonly TokenAliasCycleDiagnostic[];
  readonly unknowns: readonly UnknownLabel[];
}

interface Corpus {
  readonly version: number;
  readonly cases: readonly CorpusCase[];
}

interface Score {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly misses: number;
  readonly precision: number | null;
  readonly recall: number | null;
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/theme-alias-graph-corpus-v1/corpus.json', import.meta.url),
);

const requiredCaseIds = [
  'self-reference',
  'longer-cycle',
  'chain-entering-cycle',
  'existing-cycle-reordered-declarations',
  'reused-token-names-across-unrelated-themes',
  'repaired-cycle',
  'cross-theme-unresolved-alias',
  'incomplete-theme-inventories',
];

function sameStringList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sameDiagnostic(
  left: TokenAliasCycleDiagnostic,
  right: TokenAliasCycleDiagnostic,
): boolean {
  return (
    left.code === right.code &&
    left.theme === right.theme &&
    left.themeFile === right.themeFile &&
    sameStringList(left.memberKeys, right.memberKeys) &&
    sameStringList(left.downstreamAliases, right.downstreamAliases)
  );
}

function scoreDiagnostics(
  expected: readonly TokenAliasCycleDiagnostic[],
  actual: readonly TokenAliasCycleDiagnostic[],
): Score {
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
    precision: actual.length > 0 ? truePositives / actual.length : null,
    recall: expected.length > 0 ? truePositives / expected.length : null,
  };
}

function assertExactCaseMatch(
  caseId: string,
  expected: readonly TokenAliasCycleDiagnostic[],
  actual: readonly TokenAliasCycleDiagnostic[],
): void {
  const measured = scoreDiagnostics(expected, actual);
  expect(measured.falsePositives, `${caseId}: spurious diagnostics`).toBe(0);
  expect(measured.misses, `${caseId}: missed diagnostics`).toBe(0);
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  const ids = corpus.cases.map((item) => item.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...requiredCaseIds].sort());
  return corpus;
}

describe('VisualGuard theme alias graph corpus v1', () => {
  it('replays determinate cases with exact attribution and reports unknowns separately', () => {
    const corpus = loadCorpus();
    const determinateExpected: TokenAliasCycleDiagnostic[] = [];
    const determinateActual: TokenAliasCycleDiagnostic[] = [];
    const unknownReports: { caseId: string; unknowns: readonly UnknownLabel[] }[] = [];

    for (const item of corpus.cases) {
      const result = compareTokenAliasCycles({ before: item.before, after: item.after });
      expect(result.comparatorVersion, item.id).toBe(TOKEN_ALIAS_CYCLES_VERSION);
      expect(result.diagnostics, item.id).toEqual(item.expected);
      assertExactCaseMatch(item.id, item.expected, result.diagnostics);

      if (item.category === 'unknown') {
        expect(item.expected, `${item.id}: unknown cases must not expect diagnostics`).toEqual([]);
        expect(
          item.unknowns.length,
          `${item.id}: unknown cases must list unknown themes`,
        ).toBeGreaterThan(0);
        unknownReports.push({ caseId: item.id, unknowns: item.unknowns });
        continue;
      }

      expect(item.unknowns, `${item.id}: determinate cases must have no unknowns`).toEqual([]);
      determinateExpected.push(...item.expected);
      determinateActual.push(...result.diagnostics);
    }

    const measured = scoreDiagnostics(determinateExpected, determinateActual);
    const totalUnknownThemes = unknownReports.reduce(
      (sum, entry) => sum + entry.unknowns.length,
      0,
    );
    console.info('theme alias graph corpus determinate scores', measured);
    console.info('theme alias graph corpus unknowns (excluded from P/R)', {
      unknownCases: unknownReports.length,
      unknownThemes: totalUnknownThemes,
    });

    expect(measured).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(totalUnknownThemes).toBe(2);
  });

  it('keeps upstream entering tokens out of memberKeys', () => {
    const item = loadCorpus().cases.find((candidate) => candidate.id === 'chain-entering-cycle')!;
    const { diagnostics } = compareTokenAliasCycles({ before: item.before, after: item.after });
    expect(diagnostics).toHaveLength(1);
    const [diagnostic] = diagnostics;
    expect(diagnostic!.memberKeys).toEqual(['action.bg', 'brand.base']);
    expect(diagnostic!.downstreamAliases).toEqual(['action.hover', 'button.primary', 'cta.fill']);
    for (const upstream of diagnostic!.downstreamAliases) {
      expect(diagnostic!.memberKeys).not.toContain(upstream);
    }
  });

  it('fails the suite assertion on a missed positive or a spurious diagnostic', () => {
    const item = loadCorpus().cases.find((candidate) => candidate.id === 'self-reference')!;
    const actual = compareTokenAliasCycles({ before: item.before, after: item.after }).diagnostics;

    // Missed positive: drop the returned diagnostic.
    expect(scoreDiagnostics(item.expected, [])).toEqual({
      truePositives: 0,
      falsePositives: 0,
      misses: 1,
      precision: null,
      recall: 0,
    });
    expect(() => assertExactCaseMatch(item.id, item.expected, [])).toThrow(/missed diagnostics/);

    // Spurious diagnostic: append an unexpected entry.
    const spurious: TokenAliasCycleDiagnostic = {
      code: 'new-alias-cycle',
      theme: 'light',
      themeFile: 'themes/light.tokens.json',
      memberKeys: ['border.default'],
      downstreamAliases: [],
    };
    expect(scoreDiagnostics(item.expected, [...actual, spurious])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
    expect(() => assertExactCaseMatch(item.id, item.expected, [...actual, spurious])).toThrow(
      /spurious diagnostics/,
    );
  });
});
