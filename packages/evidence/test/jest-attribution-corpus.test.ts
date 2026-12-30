import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  associateFrontendJestTests,
  normalizeFrontendJestReport,
  type FrontendJestAssociation,
  type FrontendJestProvenance,
} from '../src/frontend-jest-reports.js';
import { NormalizationError } from '../src/sarif.js';

type AttributionLabel = {
  readonly findingId: string;
  readonly reportId: string;
  readonly testCaseIndex: number;
  readonly path: string | null;
  readonly name: string;
};

type ScoredCase = {
  readonly id: string;
  readonly outcome: 'scored';
  readonly provenance: FrontendJestProvenance;
  readonly report: unknown;
  readonly associations: readonly FrontendJestAssociation[];
  readonly expected: readonly AttributionLabel[];
};

type NonScoredCase = {
  readonly id: string;
  readonly outcome: 'non_scored';
  readonly provenance: FrontendJestProvenance;
  readonly report: unknown;
  readonly associations: readonly FrontendJestAssociation[];
  readonly expectedSummary: {
    readonly tests: number;
    readonly passed: number;
    readonly failed: number;
    readonly error: number;
    readonly skipped: number;
  };
  readonly expectedTestCases: number;
};

type RejectedCase = {
  readonly id: string;
  readonly outcome: 'rejected';
  readonly provenance: FrontendJestProvenance;
  readonly report: unknown;
  readonly expectedError: string;
};

type CorpusCase = ScoredCase | NonScoredCase | RejectedCase;

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/jest-attribution-corpus-v1/corpus.json', import.meta.url),
);

const labelKey = (label: AttributionLabel) =>
  JSON.stringify([label.findingId, label.reportId, label.testCaseIndex, label.path, label.name]);

function score(expected: readonly string[], actual: readonly string[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = unmatched.indexOf(observation);
    if (index < 0) continue;
    unmatched.splice(index, 1);
    truePositives++;
  }
  const falsePositives = actual.length - truePositives;
  const misses = unmatched.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

describe('FrontendForge Jest attribution corpus v1', () => {
  it('matches independently authored finding and test identities one to one', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: CorpusCase[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [
        'contradictory-totals',
        'duplicate-title-two-files',
        'empty-suite',
        'parameterized-failures',
        'passing-repair',
        'skipped-assertions',
        'stale-scope',
        'startup-error',
        'unrelated-failure',
      ].sort(),
    );

    const expected: string[] = [];
    const actual: string[] = [];
    const nonScoredIds: string[] = [];
    const rejectedIds: string[] = [];

    for (const item of corpus.cases) {
      if (item.outcome === 'rejected') {
        rejectedIds.push(item.id);
        let caught: unknown;
        try {
          normalizeFrontendJestReport(item.report, item.provenance);
        } catch (error) {
          caught = error;
        }
        expect(caught, item.id).toBeInstanceOf(NormalizationError);
        expect((caught as NormalizationError).reason, item.id).toBe(item.expectedError);
        continue;
      }

      const normalized = normalizeFrontendJestReport(item.report, item.provenance);
      const matches = associateFrontendJestTests(
        item.provenance.reportId,
        normalized,
        item.associations,
      );

      if (item.outcome === 'non_scored') {
        nonScoredIds.push(item.id);
        expect(matches, item.id).toEqual([]);
        expect(normalized.testCases.length, item.id).toBe(item.expectedTestCases);
        expect(
          {
            tests: normalized.summary.tests,
            passed: normalized.summary.passed,
            failed: normalized.summary.failed,
            error: normalized.summary.error,
            skipped: normalized.summary.skipped,
          },
          item.id,
        ).toEqual(item.expectedSummary);
        if (item.id === 'skipped-assertions') {
          expect(
            () =>
              associateFrontendJestTests(item.provenance.reportId, normalized, [
                { testCaseIndex: 0, findingId: 'finding-skipped' },
              ]),
            item.id,
          ).toThrow(NormalizationError);
        }
        continue;
      }

      const observedLabels: AttributionLabel[] = matches.map((match) => {
        const testCase = normalized.testCases[match.testCaseIndex]!;
        return {
          findingId: match.findingId,
          reportId: match.reportId,
          testCaseIndex: match.testCaseIndex,
          path: testCase.path,
          name: testCase.name,
        };
      });

      expect(observedLabels, item.id).toEqual(item.expected);
      expected.push(...item.expected.map(labelKey));
      actual.push(...observedLabels.map(labelKey));
    }

    expect(nonScoredIds.sort()).toEqual(
      ['empty-suite', 'skipped-assertions', 'startup-error'].sort(),
    );
    expect(rejectedIds.sort()).toEqual(['contradictory-totals', 'stale-scope'].sort());

    const metrics = score(expected, actual);
    console.info('FrontendForge Jest attribution corpus scores', {
      ...metrics,
      nonScoredCases: nonScoredIds.length,
      rejectedCases: rejectedIds.length,
    });
    expect(metrics).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const changedLabel = [...actual];
    changedLabel[0] = labelKey({
      findingId: 'finding-checkout-label',
      reportId: 'jest-duplicate-title',
      testCaseIndex: 0,
      path: 'src/settings/button.test.tsx',
      name: 'Button renders accessible label',
    });
    expect(score(expected, changedLabel)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      misses: 1,
      precision: 0.75,
      recall: 0.75,
    });
  });
});
