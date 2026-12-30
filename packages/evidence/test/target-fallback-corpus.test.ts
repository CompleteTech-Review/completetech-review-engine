import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  checkBrowserFeatureFallbacks,
  type BrowserFeatureFallbackInput,
  type BrowserFeatureFallbackPathResult,
  type BrowserFeatureFallbackResult,
  type FallbackPathStatus,
} from '../src/browser-feature-fallbacks.js';
import type { SupportStatus } from '../src/browser-support-check.js';

interface CorpusCase {
  readonly id: string;
  readonly description: string;
  readonly input: BrowserFeatureFallbackInput;
}

interface CorpusCasesFile {
  readonly version: number;
  readonly description: string;
  readonly cases: readonly CorpusCase[];
}

interface ExpectedPrimaryOutcome {
  readonly browser: string;
  readonly version: string;
  readonly status: SupportStatus;
}

interface ExpectedPathOutcome {
  readonly pathId: string;
  readonly browser: string;
  readonly version: string;
  readonly status: FallbackPathStatus;
}

interface ExpectedCase {
  readonly id: string;
  readonly tableRevisionMatches: boolean;
  readonly everyPathIncompatible: boolean;
  readonly unscoredForIncompatibility: boolean;
  readonly primary: readonly ExpectedPrimaryOutcome[];
  readonly pathOutcomes: readonly ExpectedPathOutcome[];
}

interface CorpusExpectedFile {
  readonly version: number;
  readonly description: string;
  readonly cases: readonly ExpectedCase[];
}

interface ScoreBucket {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly falseNegatives: number;
  readonly precision: number | null;
  readonly recall: number | null;
  readonly unscoredCases: number;
}

const fixtureDir = new URL(
  '../../../fixtures/evaluation/target-fallback-corpus-v1/',
  import.meta.url,
);
const casesPath = fileURLToPath(new URL('cases.json', fixtureDir));
const expectedPath = fileURLToPath(new URL('expected.json', fixtureDir));

function assertUniqueAlignedCaseIds(
  cases: readonly { readonly id: string }[],
  expectedCases: readonly { readonly id: string }[],
): void {
  const caseIds = new Set<string>();
  for (const item of cases) {
    if (!item.id) throw new Error('missing case ID in cases.json');
    if (caseIds.has(item.id)) throw new Error(`repeated case ID in cases.json: ${item.id}`);
    caseIds.add(item.id);
  }

  const expectedIds = new Set<string>();
  for (const item of expectedCases) {
    if (!item.id) throw new Error('missing case ID in expected.json');
    if (expectedIds.has(item.id)) {
      throw new Error(`repeated case ID in expected.json: ${item.id}`);
    }
    expectedIds.add(item.id);
  }

  for (const id of expectedIds) {
    if (!caseIds.has(id)) throw new Error(`missing case ID in cases.json: ${id}`);
  }
  for (const id of caseIds) {
    if (!expectedIds.has(id)) throw new Error(`missing case ID in expected.json: ${id}`);
  }
}

function outcomeKey(outcome: {
  readonly caseId: string;
  readonly pathId: string;
  readonly browser: string;
  readonly version: string;
  readonly status: FallbackPathStatus;
}): string {
  return JSON.stringify([
    outcome.caseId,
    outcome.pathId,
    outcome.browser,
    outcome.version,
    outcome.status,
  ]);
}

function scoreExactOnce(
  expectedKeys: readonly string[],
  actualKeys: readonly string[],
  unscoredCases: number,
): ScoreBucket {
  const remaining = new Map<string, number>();
  for (const key of expectedKeys) {
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }

  let truePositives = 0;
  for (const key of actualKeys) {
    const count = remaining.get(key) ?? 0;
    if (count > 0) {
      truePositives++;
      remaining.set(key, count - 1);
    }
  }

  const falsePositives = actualKeys.length - truePositives;
  let falseNegatives = 0;
  for (const count of remaining.values()) {
    falseNegatives += count;
  }

  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;

  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
    unscoredCases,
  };
}

function flattenPaths(result: BrowserFeatureFallbackResult): BrowserFeatureFallbackPathResult[] {
  const usage = result.usages[0];
  if (!usage) return [];
  return [...usage.supportedPaths, ...usage.incompatiblePaths, ...usage.unresolvedPaths];
}

function evaluateCorpus(cases: readonly CorpusCase[], expectedCases: readonly ExpectedCase[]) {
  assertUniqueAlignedCaseIds(cases, expectedCases);

  const expectedById = new Map(expectedCases.map((item) => [item.id, item]));
  const expectedIncompatible: string[] = [];
  const actualIncompatible: string[] = [];
  const expectedUnresolved: string[] = [];
  const actualUnresolved: string[] = [];
  const unscoredForIncompatibilityIds: string[] = [];
  const perCaseResults = new Map<string, BrowserFeatureFallbackResult>();

  for (const item of cases) {
    const expected = expectedById.get(item.id)!;
    const result = checkBrowserFeatureFallbacks(item.input);
    perCaseResults.set(item.id, result);

    const allPaths = flattenPaths(result);
    for (const label of expected.pathOutcomes) {
      const key = outcomeKey({ caseId: item.id, ...label });
      if (label.status === 'incompatible' && !expected.unscoredForIncompatibility) {
        expectedIncompatible.push(key);
      }
      if (label.status === 'unresolved') {
        expectedUnresolved.push(key);
      }
    }

    if (expected.unscoredForIncompatibility) {
      unscoredForIncompatibilityIds.push(item.id);
    }

    for (const pathResult of allPaths) {
      const browser = pathResult.target?.browser ?? 'none';
      const version = pathResult.target?.version ?? 'none';
      const key = outcomeKey({
        caseId: item.id,
        pathId: pathResult.id,
        browser,
        version,
        status: pathResult.status,
      });
      if (pathResult.status === 'incompatible' && !expected.unscoredForIncompatibility) {
        actualIncompatible.push(key);
      }
      if (pathResult.status === 'unresolved') {
        actualUnresolved.push(key);
      }
    }
  }

  return {
    perCaseResults,
    expectedById,
    expectedIncompatible,
    actualIncompatible,
    expectedUnresolved,
    actualUnresolved,
    unscoredForIncompatibilityIds,
    incompatibleScore: scoreExactOnce(
      expectedIncompatible,
      actualIncompatible,
      unscoredForIncompatibilityIds.length,
    ),
    unresolvedScore: scoreExactOnce(expectedUnresolved, actualUnresolved, 0),
  };
}

describe('target fallback corpus v1', () => {
  const casesFile = JSON.parse(readFileSync(casesPath, 'utf8')) as CorpusCasesFile;
  const expectedFile = JSON.parse(readFileSync(expectedPath, 'utf8')) as CorpusExpectedFile;

  it('replays every versioned fixture and scores definite incompatibilities separately from unresolved paths', () => {
    expect(casesFile.version).toBe(1);
    expect(expectedFile.version).toBe(1);

    const evaluation = evaluateCorpus(casesFile.cases, expectedFile.cases);

    for (const item of casesFile.cases) {
      const result = evaluation.perCaseResults.get(item.id)!;
      const expected = evaluation.expectedById.get(item.id)!;
      const usage = result.usages[0]!;

      expect(result.provenance.evidenceLevel, item.id).toBe('static_tool');
      expect(result.provenance.tableRevisionMatches, item.id).toBe(expected.tableRevisionMatches);
      expect(usage.everyPathIncompatible, item.id).toBe(expected.everyPathIncompatible);

      expect(
        usage.primary.map((diag) => ({
          browser: diag.target?.browser,
          version: diag.target?.version,
          status: diag.status,
        })),
        `${item.id}: primary`,
      ).toEqual(expected.primary);

      const actualPathOutcomes = flattenPaths(result)
        .map((path) => ({
          pathId: path.id,
          browser: path.target?.browser ?? 'none',
          version: path.target?.version ?? 'none',
          status: path.status,
        }))
        .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
      const expectedPathOutcomes = [...expected.pathOutcomes].sort((a, b) =>
        JSON.stringify(a).localeCompare(JSON.stringify(b)),
      );

      expect(actualPathOutcomes, `${item.id}: pathOutcomes`).toEqual(expectedPathOutcomes);
    }

    expect(evaluation.unscoredForIncompatibilityIds.sort()).toEqual([
      'absent-support-entries-unresolved',
      'table-revision-mismatch-unresolved',
    ]);

    expect(evaluation.incompatibleScore).toEqual({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
      unscoredCases: 2,
    });

    expect(evaluation.unresolvedScore).toEqual({
      truePositives: 7,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
      unscoredCases: 0,
    });
  });

  it('detects wrong labels and scores exact matches only once each', () => {
    const evaluation = evaluateCorpus(casesFile.cases, expectedFile.cases);

    const wrongTargetActual = [...evaluation.actualIncompatible];
    wrongTargetActual[0] = outcomeKey({
      caseId: 'single-target-last-path-lost',
      pathId: 'multi-flex-plus-gap',
      browser: 'beta',
      version: '2',
      status: 'incompatible',
    });

    expect(
      scoreExactOnce(
        evaluation.expectedIncompatible,
        wrongTargetActual,
        evaluation.unscoredForIncompatibilityIds.length,
      ),
    ).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.5,
      recall: 0.5,
      unscoredCases: 2,
    });

    const duplicatedActual = [...evaluation.actualIncompatible, evaluation.actualIncompatible[0]!];
    expect(
      scoreExactOnce(
        evaluation.expectedIncompatible,
        duplicatedActual,
        evaluation.unscoredForIncompatibilityIds.length,
      ),
    ).toEqual({
      truePositives: 2,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 2 / 3,
      recall: 1,
      unscoredCases: 2,
    });
  });

  it('rejects missing or repeated case IDs between cases and expected labels', () => {
    const missingFromExpected = expectedFile.cases.slice(1);
    expect(() => assertUniqueAlignedCaseIds(casesFile.cases, missingFromExpected)).toThrow(
      /missing case ID/,
    );

    const missingFromCases = casesFile.cases.slice(1);
    expect(() => assertUniqueAlignedCaseIds(missingFromCases, expectedFile.cases)).toThrow(
      /missing case ID/,
    );

    const repeatedInCases = [...casesFile.cases, casesFile.cases[0]!];
    expect(() => assertUniqueAlignedCaseIds(repeatedInCases, expectedFile.cases)).toThrow(
      /repeated case ID/,
    );

    const repeatedInExpected = [...expectedFile.cases, expectedFile.cases[0]!];
    expect(() => assertUniqueAlignedCaseIds(casesFile.cases, repeatedInExpected)).toThrow(
      /repeated case ID/,
    );
  });
});
