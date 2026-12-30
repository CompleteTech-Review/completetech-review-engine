import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  reviewVeleroNamespaceCoverage,
  type VeleroNamespaceCoverageInput,
  type VeleroScheduleConflictReason,
  type VeleroScheduleCoordinate,
} from '../src/velero-namespace-coverage.js';

interface ExclusionLabel {
  readonly clusterId: string;
  readonly revision: string;
  readonly namespace: string;
  readonly excludedSchedules: readonly VeleroScheduleCoordinate[];
}

interface SelectionLabel {
  readonly clusterId: string;
  readonly revision: string;
  readonly namespace: string;
  readonly selectedSchedules: readonly VeleroScheduleCoordinate[];
}

interface UnknownLabel {
  readonly clusterId: string;
  readonly revision: string;
  readonly namespace: string;
  readonly unknownSchedules: readonly VeleroScheduleCoordinate[];
}

interface ConflictLabel {
  readonly clusterId: string;
  readonly revision: string;
  readonly namespace: string;
  readonly name: string;
  readonly reasons: readonly VeleroScheduleConflictReason[];
}

interface CorpusCase {
  readonly id: string;
  readonly description: string;
  readonly category:
    'definite-exclusion' | 'clean-change' | 'corrected-revision' | 'unscored-unknown';
  readonly input: VeleroNamespaceCoverageInput;
  readonly expectedExclusions: readonly ExclusionLabel[];
  readonly expectedSelections: readonly SelectionLabel[];
  readonly expectedUnknowns: readonly UnknownLabel[];
  readonly expectedConflicts: readonly ConflictLabel[];
}

interface Corpus {
  readonly version: number;
  readonly description: string;
  readonly cases: readonly CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/namespace-backup-corpus-v1/corpus.json', import.meta.url),
);

const REQUIRED_CASE_IDS = [
  'same-namespace-two-clusters-definite-exclusion',
  'corrected-revision-restores-selection',
  'supported-explicit-inclusion-clean',
  'unrelated-namespace-excluded-clean',
  'contradictory-schedule-declarations',
  'incomplete-extraction-remains-unknown',
  'definite-exclusion-exclude-mode-secondary-cluster',
] as const;

const coordinateKey = (coord: VeleroScheduleCoordinate): string =>
  JSON.stringify([coord.clusterId, coord.revision, coord.namespace, coord.name]);

const exclusionKey = (label: ExclusionLabel): string =>
  JSON.stringify([
    label.clusterId,
    label.revision,
    label.namespace,
    label.excludedSchedules.map(coordinateKey),
  ]);

function validateCaseIds(
  cases: readonly { readonly id: string }[],
  requiredIds: readonly string[],
): void {
  const seen = new Set<string>();
  const duplicates: string[] = [];
  for (const item of cases) {
    if (seen.has(item.id)) duplicates.push(item.id);
    seen.add(item.id);
  }
  if (duplicates.length > 0) {
    throw new Error(`duplicate case IDs: ${duplicates.sort().join(', ')}`);
  }
  const missing = requiredIds.filter((id) => !seen.has(id));
  if (missing.length > 0) {
    throw new Error(`missing case IDs: ${missing.sort().join(', ')}`);
  }
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  validateCaseIds(corpus.cases, REQUIRED_CASE_IDS);
  expect(corpus.cases.map((item) => item.id).sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  return corpus;
}

function scoreExactMatches(expected: readonly string[], actual: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(observation);
    if (index < 0) continue;
    remaining.splice(index, 1);
    truePositives++;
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

describe('RecoveryGuard Velero namespace backup corpus v1', () => {
  it('runs reviewVeleroNamespaceCoverage on every versioned fixture and scores exact exclusions', () => {
    const corpus = loadCorpus();
    const expectedExclusionKeys: string[] = [];
    const actualExclusionKeys: string[] = [];
    let unscoredCases = 0;
    let unscoredOutcomes = 0;

    for (const item of corpus.cases) {
      const inputSnapshot = structuredClone(item.input);
      const report = reviewVeleroNamespaceCoverage(item.input);
      expect(item.input, `${item.id}: input must not be mutated`).toEqual(inputSnapshot);
      expect(report.evidenceLevel, `${item.id}: report evidenceLevel`).toBe('model_inferred');
      expect(
        report.limitations.some((line) => line.includes('do not establish that backups executed')),
        `${item.id}: report must disclaim backup execution and restore success`,
      ).toBe(true);

      for (const assessment of report.assessments) {
        expect(assessment.evidenceLevel, `${item.id}: assessment evidenceLevel`).toBe(
          'model_inferred',
        );
      }

      const actualExclusions: ExclusionLabel[] = report.assessments
        .filter((a) => a.status === 'excluded')
        .map(({ clusterId, revision, namespace, excludedSchedules }) => ({
          clusterId,
          revision,
          namespace,
          excludedSchedules,
        }));
      const actualSelections: SelectionLabel[] = report.assessments
        .filter((a) => a.status === 'selected')
        .map(({ clusterId, revision, namespace, selectedSchedules }) => ({
          clusterId,
          revision,
          namespace,
          selectedSchedules,
        }));
      const actualUnknowns: UnknownLabel[] = report.assessments
        .filter((a) => a.status === 'unknown')
        .map(({ clusterId, revision, namespace, unknownSchedules }) => ({
          clusterId,
          revision,
          namespace,
          unknownSchedules,
        }));
      const actualConflicts: ConflictLabel[] = report.conflicts.map(
        ({ clusterId, revision, namespace, name, reasons }) => ({
          clusterId,
          revision,
          namespace,
          name,
          reasons,
        }),
      );

      expect(actualExclusions, `${item.id}: definite exclusions`).toEqual(item.expectedExclusions);
      expect(actualSelections, `${item.id}: explicit selections`).toEqual(item.expectedSelections);
      expect(actualUnknowns, `${item.id}: unknown outcomes`).toEqual(item.expectedUnknowns);
      expect(actualConflicts, `${item.id}: schedule conflicts`).toEqual(item.expectedConflicts);

      if (actualUnknowns.length > 0) {
        unscoredCases++;
        unscoredOutcomes += actualUnknowns.length;
      }

      expectedExclusionKeys.push(...item.expectedExclusions.map(exclusionKey));
      actualExclusionKeys.push(...actualExclusions.map(exclusionKey));
    }

    const metrics = {
      ...scoreExactMatches(expectedExclusionKeys, actualExclusionKeys),
      unscoredCases,
      unscoredOutcomes,
    };
    console.info('Namespace backup corpus exact-exclusion scores', metrics);
    expect(metrics).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
      unscoredCases: 3,
      unscoredOutcomes: 3,
    });
  });

  it('scores each exact match once and detects a wrong label', () => {
    const corpus = loadCorpus();
    const firstExclusionCase = corpus.cases.find(
      (candidate) => candidate.id === 'same-namespace-two-clusters-definite-exclusion',
    )!;
    const secondExclusionCase = corpus.cases.find(
      (candidate) => candidate.id === 'definite-exclusion-exclude-mode-secondary-cluster',
    )!;

    const expected = [
      ...firstExclusionCase.expectedExclusions.map(exclusionKey),
      ...secondExclusionCase.expectedExclusions.map(exclusionKey),
    ];
    const actual = [
      ...reviewVeleroNamespaceCoverage(firstExclusionCase.input)
        .assessments.filter((a) => a.status === 'excluded')
        .map(exclusionKey),
      ...reviewVeleroNamespaceCoverage(secondExclusionCase.input)
        .assessments.filter((a) => a.status === 'excluded')
        .map(exclusionKey),
    ];

    const wrongClusterLabel = [
      exclusionKey({
        ...firstExclusionCase.expectedExclusions[0]!,
        clusterId: 'cluster-b',
      }),
      expected[1]!,
    ];
    expect(scoreExactMatches(wrongClusterLabel, actual)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });

    const duplicatedActual = [actual[0]!, actual[0]!];
    expect(scoreExactMatches([expected[0]!], duplicatedActual)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
  });

  it('rejects missing or repeated case IDs', () => {
    const corpus = loadCorpus();
    const withoutFirst = corpus.cases.slice(1);
    expect(() => validateCaseIds(withoutFirst, REQUIRED_CASE_IDS)).toThrow(/missing case IDs/);

    const withDuplicate = [...corpus.cases, corpus.cases[0]!];
    expect(() => validateCaseIds(withDuplicate, REQUIRED_CASE_IDS)).toThrow(/duplicate case IDs/);
  });
});
