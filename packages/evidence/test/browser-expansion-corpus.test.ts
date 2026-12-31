import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BROWSER_SUPPORT_CHECK_VERSION,
  type BrowserSupportDiagnostic,
  type BrowserSupportInput,
  type BrowserTarget,
  type FeatureUsage,
} from '../src/browser-support-check.js';
import {
  BROWSER_TARGET_EXPANSION_VERSION,
  findBrowserTargetExpansion,
} from '../src/browser-target-expansion.js';

type ExpectedOutcome = {
  tableRevision: string | null;
  newTargets: BrowserTarget[];
  newlyUnsupported: BrowserSupportDiagnostic[];
  partial: BrowserSupportDiagnostic[];
  unknown: BrowserSupportDiagnostic[];
};

type CorpusCase = {
  id: string;
  description: string;
  useTable: boolean;
  beforeTargets: BrowserTarget[];
  afterTargets: BrowserTarget[];
  expected: ExpectedOutcome;
};

type Corpus = {
  schemaVersion: number;
  corpusId: string;
  agentId: string;
  checkerVersion: string;
  scope: string;
  usages: FeatureUsage[];
  table: NonNullable<BrowserSupportInput['table']>;
  cases: CorpusCase[];
};

type AttributedDiagnostic = {
  caseId: string;
  bucket: 'newlyUnsupported' | 'partial' | 'unknown';
  diagnostic: BrowserSupportDiagnostic;
};

type Score = {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precisionDenominator: number;
  recallDenominator: number;
  precision: number | null;
  recall: number | null;
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/browser-expansion-corpus-v1/corpus.json', import.meta.url),
);

const REQUIRED_CASE_IDS = [
  'expansion-mixed-support-and-existing-unsupported',
  'expansion-duplicates-reordering-and-removal',
  'no-expansion-reorder-repeat-and-remove-only',
  'expansion-absent-cells',
  'expansion-without-table',
] as const;

function diagnosticIdentity(item: AttributedDiagnostic): string {
  const d = item.diagnostic;
  return JSON.stringify([
    item.caseId,
    item.bucket,
    d.feature,
    d.source.repository,
    d.source.revision,
    d.source.path,
    d.source.line,
    d.target?.browser ?? null,
    d.target?.version ?? null,
    d.status,
    d.reason,
    [...d.flags],
  ]);
}

function scoreOneToOne(
  expected: readonly AttributedDiagnostic[],
  actual: readonly AttributedDiagnostic[],
): Score {
  const remaining = expected.map(diagnosticIdentity);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(diagnosticIdentity(item));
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

function assertExactDeterminateScore(
  expected: readonly AttributedDiagnostic[],
  actual: readonly AttributedDiagnostic[],
  label: string,
): Score {
  const score = scoreOneToOne(expected, actual);
  expect(score, label).toEqual({
    truePositives: expected.length,
    falsePositives: 0,
    falseNegatives: 0,
    precisionDenominator: expected.length,
    recallDenominator: expected.length,
    precision: expected.length ? 1 : null,
    recall: expected.length ? 1 : null,
  });
  return score;
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('browser-expansion-corpus-v1');
  expect(corpus.agentId).toBe('platformscout');
  expect(corpus.checkerVersion).toBe(BROWSER_TARGET_EXPANSION_VERSION);
  expect(corpus.scope).toMatch(/fallback selection/i);
  expect(corpus.scope).toMatch(/network data/i);
  expect(corpus.usages).toHaveLength(4);
  expect(corpus.table.revision).toBe('synthetic-compat-2026-01');
  const ids = corpus.cases.map((entry) => entry.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  return corpus;
}

function toAttributed(
  caseId: string,
  result: {
    readonly newlyUnsupported: readonly BrowserSupportDiagnostic[];
    readonly partial: readonly BrowserSupportDiagnostic[];
    readonly unknown: readonly BrowserSupportDiagnostic[];
  },
): {
  determinate: AttributedDiagnostic[];
  unknown: AttributedDiagnostic[];
} {
  return {
    determinate: [
      ...result.newlyUnsupported.map((diagnostic) => ({
        caseId,
        bucket: 'newlyUnsupported' as const,
        diagnostic,
      })),
      ...result.partial.map((diagnostic) => ({
        caseId,
        bucket: 'partial' as const,
        diagnostic,
      })),
    ],
    unknown: result.unknown.map((diagnostic) => ({
      caseId,
      bucket: 'unknown' as const,
      diagnostic,
    })),
  };
}

describe('PlatformScout browser target expansion corpus v1', () => {
  it('replays fixed usages with exact provenance, associations, determinate scoring, and separate unknowns', () => {
    const corpus = loadCorpus();
    const expectedDeterminateAll: AttributedDiagnostic[] = [];
    const actualDeterminateAll: AttributedDiagnostic[] = [];
    const expectedUnknownAll: AttributedDiagnostic[] = [];
    const actualUnknownAll: AttributedDiagnostic[] = [];

    for (const entry of corpus.cases) {
      const result = findBrowserTargetExpansion({
        usages: corpus.usages,
        usageInventoryComplete: true,
        beforeTargets: entry.beforeTargets,
        afterTargets: entry.afterTargets,
        ...(entry.useTable ? { table: corpus.table } : {}),
      });

      expect(result.provenance, `${entry.id}: provenance`).toEqual({
        validatorVersion: BROWSER_TARGET_EXPANSION_VERSION,
        checkVersion: BROWSER_SUPPORT_CHECK_VERSION,
        tableRevision: entry.expected.tableRevision,
        evidenceLevel: 'static_tool',
      });
      expect(result.newTargets, `${entry.id}: newTargets`).toEqual(entry.expected.newTargets);
      expect(result.newlyUnsupported, `${entry.id}: newlyUnsupported`).toEqual(
        entry.expected.newlyUnsupported,
      );
      expect(result.partial, `${entry.id}: partial`).toEqual(entry.expected.partial);
      expect(result.unknown, `${entry.id}: unknown`).toEqual(entry.expected.unknown);

      // Existing unsupported tuple (css.subgrid on alpha 10) must never be charged to expansion.
      for (const diagnostic of [...result.newlyUnsupported, ...result.partial, ...result.unknown]) {
        expect(
          diagnostic.feature === 'css.subgrid' &&
            diagnostic.target?.browser === 'alpha' &&
            diagnostic.target?.version === '10',
          `${entry.id}: existing unsupported tuple must not be charged`,
        ).toBe(false);
      }

      const expectedBuckets = toAttributed(entry.id, entry.expected);
      const actualBuckets = toAttributed(entry.id, result);
      assertExactDeterminateScore(
        expectedBuckets.determinate,
        actualBuckets.determinate,
        `${entry.id}: determinate score`,
      );
      expect(scoreOneToOne(expectedBuckets.unknown, actualBuckets.unknown)).toMatchObject({
        truePositives: expectedBuckets.unknown.length,
        falsePositives: 0,
        falseNegatives: 0,
      });

      expectedDeterminateAll.push(...expectedBuckets.determinate);
      actualDeterminateAll.push(...actualBuckets.determinate);
      expectedUnknownAll.push(...expectedBuckets.unknown);
      actualUnknownAll.push(...actualBuckets.unknown);
    }

    const determinateScore = assertExactDeterminateScore(
      expectedDeterminateAll,
      actualDeterminateAll,
      'corpus determinate precision and recall',
    );
    expect(determinateScore.truePositives).toBe(4);
    expect(actualDeterminateAll.filter((item) => item.bucket === 'newlyUnsupported')).toHaveLength(
      2,
    );
    expect(actualDeterminateAll.filter((item) => item.bucket === 'partial')).toHaveLength(2);

    const unknownSummary = {
      total: actualUnknownAll.length,
      missingEntry: actualUnknownAll.filter((item) => item.diagnostic.reason === 'missing-entry')
        .length,
      missingTable: actualUnknownAll.filter((item) => item.diagnostic.reason === 'missing-table')
        .length,
    };
    expect(scoreOneToOne(expectedUnknownAll, actualUnknownAll)).toMatchObject({
      truePositives: 9,
      falsePositives: 0,
      falseNegatives: 0,
    });
    expect(unknownSummary).toEqual({
      total: 9,
      missingEntry: 5,
      missingTable: 4,
    });
  });

  it('fails the suite on a missed positive or a spurious determinate result', () => {
    const corpus = loadCorpus();
    const entry = corpus.cases.find(
      (item) => item.id === 'expansion-mixed-support-and-existing-unsupported',
    )!;
    const result = findBrowserTargetExpansion({
      usages: corpus.usages,
      usageInventoryComplete: true,
      beforeTargets: entry.beforeTargets,
      afterTargets: entry.afterTargets,
      table: corpus.table,
    });
    const expectedBuckets = toAttributed(entry.id, entry.expected);
    const actualBuckets = toAttributed(entry.id, result);

    // Missed positive: drop one determinate result.
    const missedPositive = actualBuckets.determinate.slice(1);
    expect(scoreOneToOne(expectedBuckets.determinate, missedPositive)).toEqual({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 1,
      precisionDenominator: 1,
      recallDenominator: 2,
      precision: 1,
      recall: 0.5,
    });
    expect(() =>
      assertExactDeterminateScore(expectedBuckets.determinate, missedPositive, 'missed positive'),
    ).toThrow();

    // Spurious result: add an extra diagnostic charging the existing unsupported alpha 10 tuple.
    const spuriousResult: AttributedDiagnostic = {
      caseId: entry.id,
      bucket: 'newlyUnsupported',
      diagnostic: {
        feature: 'css.subgrid',
        source: corpus.usages[1]!.source,
        target: { browser: 'alpha', version: '10' },
        status: 'unsupported',
        reason: 'table-unsupported',
        flags: [],
      },
    };
    const withSpurious = [...actualBuckets.determinate, spuriousResult];
    expect(scoreOneToOne(expectedBuckets.determinate, withSpurious)).toEqual({
      truePositives: 2,
      falsePositives: 1,
      falseNegatives: 0,
      precisionDenominator: 3,
      recallDenominator: 2,
      precision: 2 / 3,
      recall: 1,
    });
    expect(() =>
      assertExactDeterminateScore(expectedBuckets.determinate, withSpurious, 'spurious result'),
    ).toThrow();
  });

  it('fails exact attribution when feature, source line, or browser version differs', () => {
    const corpus = loadCorpus();
    const entry = corpus.cases.find(
      (item) => item.id === 'expansion-duplicates-reordering-and-removal',
    )!;
    const actual = toAttributed(
      entry.id,
      findBrowserTargetExpansion({
        usages: corpus.usages,
        usageInventoryComplete: true,
        beforeTargets: entry.beforeTargets,
        afterTargets: entry.afterTargets,
        table: corpus.table,
      }),
    ).determinate;
    const expected = toAttributed(entry.id, entry.expected).determinate;

    const wrongLine: AttributedDiagnostic[] = [
      {
        ...actual[0]!,
        diagnostic: {
          ...actual[0]!.diagnostic,
          source: { ...actual[0]!.diagnostic.source, line: 999 },
        },
      },
      actual[1]!,
    ];
    expect(scoreOneToOne(expected, wrongLine)).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
    });
    expect(() => assertExactDeterminateScore(expected, wrongLine, 'wrong line')).toThrow();

    const wrongVersion: AttributedDiagnostic[] = [
      {
        ...actual[0]!,
        diagnostic: {
          ...actual[0]!.diagnostic,
          target: { browser: 'beta', version: '3' },
        },
      },
      actual[1]!,
    ];
    expect(scoreOneToOne(expected, wrongVersion)).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
    });
    expect(() => assertExactDeterminateScore(expected, wrongVersion, 'wrong version')).toThrow();

    const wrongFeature: AttributedDiagnostic[] = [
      {
        ...actual[0]!,
        diagnostic: { ...actual[0]!.diagnostic, feature: 'css.other' },
      },
      actual[1]!,
    ];
    expect(scoreOneToOne(expected, wrongFeature)).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
    });
    expect(() => assertExactDeterminateScore(expected, wrongFeature, 'wrong feature')).toThrow();
  });
});
