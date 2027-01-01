import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  LOOP_QUERY_OFFSET_WORK_VERSION,
  compareLoopQueryOffsetWork,
  type LoopQueryOffsetWorkInput,
  type LoopQueryOffsetWorkSite,
} from '../src/loop-query-offset-work.js';

type ExpectedGrowthLabel = {
  readonly functionIdentity: string;
  readonly siteIdentity: string;
  readonly requestedRows: string;
  readonly beforeSkips: string;
  readonly afterSkips: string;
  readonly skippedRowDelta: string;
};

type ExpectedExclusion = {
  readonly code: 'incomparable-strategy' | 'missing-bounds';
  readonly reason: 'non-offset-strategy' | 'requested-row-count-changed' | 'missing-loop-bound';
  readonly functionIdentity: string;
  readonly siteIdentity: string;
};

type MeasuredCase = {
  readonly id: string;
  readonly kind: 'measured';
  readonly description: string;
  readonly input: LoopQueryOffsetWorkInput;
  readonly expectedGrowth: readonly ExpectedGrowthLabel[];
};

type ExcludedCase = {
  readonly id: string;
  readonly kind: 'excluded';
  readonly description: string;
  readonly input: LoopQueryOffsetWorkInput;
  readonly expectedExclusion: ExpectedExclusion;
};

type CorpusCase = MeasuredCase | ExcludedCase;

type Corpus = {
  readonly schemaVersion: number;
  readonly corpusId: string;
  readonly checkerVersion: string;
  readonly scope: string;
  readonly cases: readonly CorpusCase[];
};

type ScoredLabel = {
  readonly caseId: string;
  readonly functionIdentity: string;
  readonly siteIdentity: string;
  readonly skippedRowDelta: string;
};

type Score = {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly falseNegatives: number;
  readonly precision: number | null;
  readonly recall: number | null;
  readonly measuredNegatives: number;
  readonly excludedCases: number;
  readonly excludedByReason: Readonly<Record<string, number>>;
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/pagination-offset-corpus-v1/corpus.json', import.meta.url),
);

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('pagination-offset-corpus-v1');
  expect(corpus.checkerVersion).toBe(LOOP_QUERY_OFFSET_WORK_VERSION);
  expect(corpus.scope).toMatch(/synthetic/i);
  expect(corpus.scope).toMatch(/no network/i);
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

/**
 * Independently enumerates a small nested loop (no closed-form arithmetic series)
 * to hand-verify requested rows and cumulative skipped rows per site.
 */
function enumerateOffsetSite(site: LoopQueryOffsetWorkSite): {
  iterations: bigint;
  requestedRows: bigint;
  cumulativeSkips: bigint;
} {
  if (site.pagination.kind !== 'offset') {
    throw new Error(`Expected offset strategy for ${site.functionIdentity}:${site.siteIdentity}`);
  }
  const bounds = site.loopBounds.map((bound) => {
    if (bound === null) {
      throw new Error(`Unexpected unresolved bound for ${site.siteIdentity}`);
    }
    return bound;
  });

  let iterations = 0n;
  let requestedRows = 0n;
  let cumulativeSkips = 0n;
  const pageSize = BigInt(site.pagination.pageSize);
  const startOffset = BigInt(site.pagination.startOffset);
  const offsetStep = BigInt(site.pagination.offsetStep);

  const visit = (depth: number): void => {
    if (depth === bounds.length) {
      cumulativeSkips += startOffset + iterations * offsetStep;
      requestedRows += pageSize;
      iterations += 1n;
      return;
    }
    const bound = bounds[depth]!;
    for (let i = 0; i < bound; i += 1) {
      visit(depth + 1);
    }
  };
  visit(0);

  return { iterations, requestedRows, cumulativeSkips };
}

function labelIdentity(label: ScoredLabel): string {
  return JSON.stringify([
    label.caseId,
    label.functionIdentity,
    label.siteIdentity,
    label.skippedRowDelta,
  ]);
}

function scoreOneToOne(
  expected: readonly ScoredLabel[],
  actual: readonly ScoredLabel[],
  measuredNegatives: number,
  excludedCases: number,
  excludedByReason: Readonly<Record<string, number>>,
): Score {
  const remaining = expected.map(labelIdentity);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(labelIdentity(item));
    if (index < 0) continue;
    truePositives += 1;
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
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
    measuredNegatives,
    excludedCases,
    excludedByReason,
  };
}

function evaluate(cases: readonly CorpusCase[]): {
  score: Score;
  expectedLabels: ScoredLabel[];
  actualLabels: ScoredLabel[];
} {
  const expectedLabels: ScoredLabel[] = [];
  const actualLabels: ScoredLabel[] = [];
  let measuredNegatives = 0;
  let excludedCases = 0;
  const excludedByReason: Record<string, number> = {};

  for (const entry of cases) {
    const result = compareLoopQueryOffsetWork(entry.input);
    expect(result.validatorVersion, entry.id).toBe(LOOP_QUERY_OFFSET_WORK_VERSION);
    expect(result.evidenceLevel, entry.id).toBe('model_inferred');
    expect(result.patternBasis, entry.id).toBe('inferred_request_pattern');

    if (entry.kind === 'excluded') {
      excludedCases += 1;
      expect(result.status, entry.id).toBe('inconclusive');
      expect(result.diagnostics, entry.id).toHaveLength(1);
      const diagnostic = result.diagnostics[0]!;
      expect(diagnostic.code, entry.id).toBe(entry.expectedExclusion.code);
      if (diagnostic.code !== 'incomparable-strategy' && diagnostic.code !== 'missing-bounds') {
        throw new Error(`${entry.id}: unexpected diagnostic code ${diagnostic.code}`);
      }
      expect(diagnostic.reason, entry.id).toBe(entry.expectedExclusion.reason);
      expect(diagnostic.functionIdentity, entry.id).toBe(entry.expectedExclusion.functionIdentity);
      expect(diagnostic.siteIdentity, entry.id).toBe(entry.expectedExclusion.siteIdentity);
      excludedByReason[diagnostic.reason] = (excludedByReason[diagnostic.reason] ?? 0) + 1;
      continue;
    }

    expect(result.status, entry.id).toBe('complete');
    if (entry.expectedGrowth.length === 0) {
      measuredNegatives += 1;
    }
    for (const label of entry.expectedGrowth) {
      expectedLabels.push({
        caseId: entry.id,
        functionIdentity: label.functionIdentity,
        siteIdentity: label.siteIdentity,
        skippedRowDelta: label.skippedRowDelta,
      });
    }
    for (const diagnostic of result.diagnostics) {
      if (diagnostic.code !== 'offset-work-increased') {
        throw new Error(`${entry.id}: unexpected diagnostic code ${diagnostic.code}`);
      }
      const delta =
        BigInt(diagnostic.after.cumulativeRequestedSkips) -
        BigInt(diagnostic.before.cumulativeRequestedSkips);
      actualLabels.push({
        caseId: entry.id,
        functionIdentity: diagnostic.functionIdentity,
        siteIdentity: diagnostic.siteIdentity,
        skippedRowDelta: delta.toString(),
      });
    }
  }

  return {
    score: scoreOneToOne(
      expectedLabels,
      actualLabels,
      measuredNegatives,
      excludedCases,
      excludedByReason,
    ),
    expectedLabels,
    actualLabels,
  };
}

describe('pagination offset corpus v1', () => {
  it('matches independently enumerated nested-loop skip counts for every measured site', () => {
    const corpus = loadCorpus();
    for (const entry of corpus.cases) {
      if (entry.kind !== 'measured') continue;
      const beforeByKey = new Map(
        entry.input.before.sites.map((site) => [
          `${site.functionIdentity}:${site.siteIdentity}`,
          site,
        ]),
      );
      const afterByKey = new Map(
        entry.input.after.sites.map((site) => [
          `${site.functionIdentity}:${site.siteIdentity}`,
          site,
        ]),
      );

      for (const label of entry.expectedGrowth) {
        const key = `${label.functionIdentity}:${label.siteIdentity}`;
        const before = enumerateOffsetSite(beforeByKey.get(key)!);
        const after = enumerateOffsetSite(afterByKey.get(key)!);
        expect(before.requestedRows, `${entry.id}:${key} before rows`).toBe(after.requestedRows);
        expect(before.requestedRows.toString(), `${entry.id}:${key} rows`).toBe(
          label.requestedRows,
        );
        expect(before.cumulativeSkips.toString(), `${entry.id}:${key} before skips`).toBe(
          label.beforeSkips,
        );
        expect(after.cumulativeSkips.toString(), `${entry.id}:${key} after skips`).toBe(
          label.afterSkips,
        );
        expect(
          (after.cumulativeSkips - before.cumulativeSkips).toString(),
          `${entry.id}:${key} delta`,
        ).toBe(label.skippedRowDelta);
      }

      if (entry.expectedGrowth.length === 0) {
        for (const [key, beforeSite] of beforeByKey) {
          const before = enumerateOffsetSite(beforeSite);
          const after = enumerateOffsetSite(afterByKey.get(key)!);
          expect(before.requestedRows, `${entry.id}:${key}`).toBe(after.requestedRows);
          expect(after.cumulativeSkips <= before.cumulativeSkips, `${entry.id}:${key}`).toBe(true);
        }
      }
    }
  });

  it('scores growth by site and exact skipped-row delta and separates excluded cases from measured negatives', () => {
    const corpus = loadCorpus();
    const { score } = evaluate(corpus.cases);
    expect(score).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
      measuredNegatives: 2,
      excludedCases: 3,
      excludedByReason: {
        'non-offset-strategy': 1,
        'requested-row-count-changed': 1,
        'missing-loop-bound': 1,
      },
    });
    console.info('Pagination offset corpus local score', score);
  });

  it('detects exchanging labels for two sites with equal total requested rows', () => {
    const corpus = loadCorpus();
    const pairCase = corpus.cases.find(
      (entry): entry is MeasuredCase => entry.id === 'nested-loop-offset-growth-pair',
    )!;
    const [firstLabel, secondLabel] = pairCase.expectedGrowth;
    expect(firstLabel!.requestedRows).toBe('120');
    expect(secondLabel!.requestedRows).toBe('120');
    expect(firstLabel!.skippedRowDelta).not.toBe(secondLabel!.skippedRowDelta);

    const swappedCases: CorpusCase[] = corpus.cases.map((entry) => {
      if (entry.id !== 'nested-loop-offset-growth-pair' || entry.kind !== 'measured') {
        return entry;
      }
      return {
        ...entry,
        expectedGrowth: [
          {
            ...firstLabel!,
            beforeSkips: secondLabel!.beforeSkips,
            afterSkips: secondLabel!.afterSkips,
            skippedRowDelta: secondLabel!.skippedRowDelta,
          },
          {
            ...secondLabel!,
            beforeSkips: firstLabel!.beforeSkips,
            afterSkips: firstLabel!.afterSkips,
            skippedRowDelta: firstLabel!.skippedRowDelta,
          },
        ],
      };
    });

    const { score } = evaluate(swappedCases);
    expect(score).toMatchObject({
      truePositives: 1,
      falsePositives: 2,
      falseNegatives: 2,
      measuredNegatives: 2,
      excludedCases: 3,
    });
    expect(score.precision).toBeCloseTo(1 / 3);
    expect(score.recall).toBeCloseTo(1 / 3);
  });

  it('detects a single corrupted skipped-row delta as one false positive and one miss', () => {
    const corpus = loadCorpus();
    const corruptedCases: CorpusCase[] = corpus.cases.map((entry) => {
      if (entry.id !== 'shifted-start-offset-growth' || entry.kind !== 'measured') {
        return entry;
      }
      return {
        ...entry,
        expectedGrowth: [
          {
            ...entry.expectedGrowth[0]!,
            skippedRowDelta: '61',
          },
        ],
      };
    });

    const { score } = evaluate(corruptedCases);
    expect(score).toMatchObject({
      truePositives: 2,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 2 / 3,
      recall: 2 / 3,
      measuredNegatives: 2,
      excludedCases: 3,
    });
  });

  it('is deterministic when site ordering in the input snapshot is reversed', () => {
    const corpus = loadCorpus();
    const original = evaluate(corpus.cases).actualLabels;
    const reversedCases: CorpusCase[] = corpus.cases.map((entry) => ({
      ...entry,
      input: {
        before: {
          ...entry.input.before,
          sites: [...entry.input.before.sites].reverse(),
        },
        after: {
          ...entry.input.after,
          sites: [...entry.input.after.sites].reverse(),
        },
      },
    }));
    const reversed = evaluate(reversedCases).actualLabels;
    expect(reversed).toEqual(original);
  });
});
