import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareReleaseExportPatternCoverage,
  RELEASE_EXPORT_PATTERN_COVERAGE_VERSION,
  type ReleaseExportPatternCoverageDiagnostic,
  type ReleaseExportPatternInventory,
} from '../src/release-export-pattern-coverage.js';

type Finding = Extract<
  ReleaseExportPatternCoverageDiagnostic,
  { code: 'lost-exposure' | 'missing-target' }
>;
type CorpusCase = {
  id: string;
  description: string;
  base: ReleaseExportPatternInventory;
  head: ReleaseExportPatternInventory;
  expected: Finding[];
};
type UnresolvedCase = {
  id: string;
  base: ReleaseExportPatternInventory;
  head: ReleaseExportPatternInventory;
  expectedCodes: string[];
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  agentId: string;
  checkerVersion: string;
  scope: string;
  cases: CorpusCase[];
  unresolvedCases: UnresolvedCase[];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/export-pattern-exclusions-v1/corpus.json', import.meta.url),
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
const CASE_IDS = [
  'specific-null-exclusion-with-live-sibling',
  'exact-target-override-missing-from-inventory',
  'nested-capture-loses-one-target',
  'replacement-punctuation-is-literal',
  'equivalent-coverage-after-target-move',
  'exact-override-retains-public-subpath',
];
const UNRESOLVED_IDS = ['ambiguous-equal-specificity-patterns', 'candidate-work-limit-exhausted'];

function identity(label: Finding): string {
  return JSON.stringify([
    label.code,
    label.packageName,
    label.subpath,
    label.condition,
    'targetPath' in label ? label.targetPath : null,
    label.evidenceLevel,
  ]);
}

function scoreOneToOne(expected: readonly Finding[], actual: readonly Finding[]) {
  const remaining = expected.map(identity);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(identity(item));
    if (index !== -1) {
      truePositives += 1;
      remaining.splice(index, 1);
    }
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

function findings(result: ReturnType<typeof compareReleaseExportPatternCoverage>): Finding[] {
  return result.diagnostics.filter(
    (item): item is Finding => item.code === 'lost-exposure' || item.code === 'missing-target',
  );
}

describe('ReleaseGuard export pattern exclusions corpus v1', () => {
  it('scores affected subpaths and reasons one to one, with no clean-case false positives', () => {
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.corpusId).toBe('export-pattern-exclusions-v1');
    expect(corpus.agentId).toBe('releaseguard');
    expect(corpus.checkerVersion).toBe(RELEASE_EXPORT_PATTERN_COVERAGE_VERSION);
    expect(corpus.cases.map(({ id }) => id)).toEqual(CASE_IDS);

    const expectedAll: Finding[] = [];
    const actualAll: Finding[] = [];
    let cleanFalsePositives = 0;
    for (const item of corpus.cases) {
      const result = compareReleaseExportPatternCoverage({ base: item.base, head: item.head });
      expect(result.status, item.id).toBe('complete');
      const actual = findings(result);
      expect(scoreOneToOne(item.expected, actual), item.id).toEqual({
        truePositives: item.expected.length,
        falsePositives: 0,
        falseNegatives: 0,
        precisionDenominator: item.expected.length,
        recallDenominator: item.expected.length,
        precision: item.expected.length ? 1 : null,
        recall: item.expected.length ? 1 : null,
      });
      if (item.expected.length === 0) cleanFalsePositives += actual.length;
      expectedAll.push(...item.expected);
      actualAll.push(...actual);
    }

    expect(scoreOneToOne(expectedAll, actualAll)).toEqual({
      truePositives: 5,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 5,
      recallDenominator: 5,
      precision: 1,
      recall: 1,
    });
    expect(cleanFalsePositives).toBe(0);
  });

  it('keeps unsupported patterns and exhausted work outside exposure-loss scoring', () => {
    expect(corpus.unresolvedCases.map(({ id }) => id)).toEqual(UNRESOLVED_IDS);
    for (const item of corpus.unresolvedCases) {
      const result = compareReleaseExportPatternCoverage({ base: item.base, head: item.head });
      expect(result.status, item.id).toBe('inconclusive');
      expect(result.diagnostics.map(({ code }) => code)).toEqual(item.expectedCodes);
      expect(findings(result), item.id).toEqual([]);
    }
  });
});
