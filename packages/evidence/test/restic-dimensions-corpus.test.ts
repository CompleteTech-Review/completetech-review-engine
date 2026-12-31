import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  RESTIC_GROUPING_DRIFT_VERSION,
  reviewResticGroupingDrift,
  type ResticGroupingComparison,
  type ResticGroupingDriftInput,
  type ResticGroupingFinding,
} from '../src/restic-grouping-drift.js';

type ExpectedFinding = Omit<ResticGroupingFinding, 'summary'>;

interface CorpusCase {
  readonly id: string;
  readonly category: 'determinate' | 'unknown';
  readonly description: string;
  readonly input: ResticGroupingDriftInput;
  readonly expectedComparisons: readonly ResticGroupingComparison[];
  readonly expectedFindings: readonly ExpectedFinding[];
}

interface Corpus {
  readonly version: number;
  readonly description: string;
  readonly cases: readonly CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/restic-dimensions-corpus-v1/corpus.json', import.meta.url),
);

const REQUIRED_CASE_IDS = [
  'add-tags',
  'drop-paths',
  'replace-host-grouping',
  'reordered-repeated-dimensions',
  'matching-policy-id-cross-repository',
  'explicit-unknown-grouping',
] as const;

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function stripSummary(finding: ResticGroupingFinding): ExpectedFinding {
  const { summary: _summary, ...rest } = finding;
  return rest;
}

function scoreExact(
  expected: readonly ExpectedFinding[],
  actual: readonly ExpectedFinding[],
): {
  truePositives: number;
  falsePositives: number;
  misses: number;
  precision: number | null;
  recall: number | null;
} {
  const remaining = expected.map(canonical);
  let truePositives = 0;
  for (const item of actual) {
    const key = canonical(item);
    const index = remaining.indexOf(key);
    if (index === -1) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: precisionDenominator > 0 ? truePositives / precisionDenominator : null,
    recall: recallDenominator > 0 ? truePositives / recallDenominator : null,
  };
}

function assertPerfectScore(
  expected: readonly ExpectedFinding[],
  actual: readonly ExpectedFinding[],
): void {
  const metrics = scoreExact(expected, actual);
  expect(metrics.misses, 'missed expected positive finding').toBe(0);
  expect(metrics.falsePositives, 'spurious positive finding').toBe(0);
  expect(metrics.precision, 'precision must be 1 on determinate cases').toBe(1);
  expect(metrics.recall, 'recall must be 1 on determinate cases').toBe(1);
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('restic dimensions corpus v1', () => {
  it('replays every synthetic case with exact normalized dimensions, sources, attribution, and separate unknown reporting', () => {
    const corpus = loadCorpus();
    const expectedDeterminateFindings: ExpectedFinding[] = [];
    const actualDeterminateFindings: ExpectedFinding[] = [];
    const unknownSummaries: Array<{ id: string; findings: ExpectedFinding[] }> = [];

    for (const item of corpus.cases) {
      const report = reviewResticGroupingDrift(item.input);

      expect(report.checkerVersion, item.id).toBe(RESTIC_GROUPING_DRIFT_VERSION);
      expect(report.agentId, item.id).toBe('recovery-guard');
      expect(report.evidenceLevel, item.id).toBe('model_inferred');
      expect(report.comparisons, `${item.id}: comparisons`).toEqual(item.expectedComparisons);

      const actualFindings = report.findings.map(stripSummary);
      expect(actualFindings, `${item.id}: findings`).toEqual(item.expectedFindings);

      for (const comparison of report.comparisons) {
        expect(comparison.evidenceLevel, item.id).toBe('model_inferred');
      }
      for (const finding of report.findings) {
        expect(finding.evidenceLevel, item.id).toBe('model_inferred');
        expect(finding.summary, item.id).not.toMatch(/will be deleted|recovery will|compliant/i);
      }

      if (item.category === 'unknown') {
        expect(
          report.comparisons.every((comparison) => comparison.status === 'unknown'),
          item.id,
        ).toBe(true);
        unknownSummaries.push({ id: item.id, findings: actualFindings });
      } else {
        expectedDeterminateFindings.push(...item.expectedFindings);
        actualDeterminateFindings.push(...actualFindings);
      }
    }

    const metrics = scoreExact(expectedDeterminateFindings, actualDeterminateFindings);
    console.info('Restic dimensions corpus v1 determinate scores', {
      ...metrics,
      unknownCases: unknownSummaries.length,
    });

    expect(metrics).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unknownSummaries).toHaveLength(1);
    expect(unknownSummaries[0]?.id).toBe('explicit-unknown-grouping');
    expect(unknownSummaries[0]?.findings[0]?.kind).toBe('unknown');
    expect(unknownSummaries[0]?.findings[0]).not.toHaveProperty('headDimensions');
  });

  it('fails the suite assertion on a missed positive or a spurious finding', () => {
    const corpus = loadCorpus();
    const determinateCases = corpus.cases.filter((item) => item.category === 'determinate');
    const expected = determinateCases.flatMap((item) => item.expectedFindings);
    const actual = determinateCases.flatMap((item) =>
      reviewResticGroupingDrift(item.input).findings.map(stripSummary),
    );

    assertPerfectScore(expected, actual);

    const missedPositive = actual.slice(1);
    expect(scoreExact(expected, missedPositive)).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 1,
      precision: 1,
      recall: 0.75,
    });
    expect(() => assertPerfectScore(expected, missedPositive)).toThrow();

    const spuriousFinding: ExpectedFinding = {
      kind: 'changed',
      repository: 'repo-alpha',
      policyId: 'hourly-logs',
      baseDimensions: ['host', 'paths', 'tags'],
      headDimensions: ['host', 'paths', 'tags'],
      removedDimensions: [],
      addedDimensions: [],
      baseSource: { file: 'synthetic/base/restic-forget.yaml', line: 48 },
      headSource: { file: 'synthetic/head/restic-forget.yaml', line: 50 },
      uncertaintyReasons: [],
      evidenceLevel: 'model_inferred',
    };
    const withSpurious = [...actual, spuriousFinding];
    expect(scoreExact(expected, withSpurious)).toEqual({
      truePositives: 4,
      falsePositives: 1,
      misses: 0,
      precision: 0.8,
      recall: 1,
    });
    expect(() => assertPerfectScore(expected, withSpurious)).toThrow();
  });
});
