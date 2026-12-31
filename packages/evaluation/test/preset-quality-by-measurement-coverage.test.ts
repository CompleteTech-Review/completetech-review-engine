import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { presetPrFindingRatesReport } from '../src/preset-pr-finding-rates.js';
import { presetPrMeasurementOverlap } from '../src/preset-pr-measurement-overlap.js';
import {
  presetQualityByMeasurementCoverage,
  type PresetQualityByMeasurementCoverageInput,
} from '../src/preset-quality-by-measurement-coverage.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

const hash = (value: string) => evaluationDocumentDigest(value);
const baseConfig: Config = {
  mode: 'recorded-reference-v1',
  agent: 'reviewer',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '1',
  model: 'model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};

function caseResult(caseId: string, tp: number, fp: number, fn: number): EvaluationCaseResult {
  return {
    caseId,
    caseDigest: hash(`case:${caseId}`),
    headDigest: hash(`head:${caseId}`),
    resultDigest: hash(`result:${caseId}:${tp}:${fp}:${fn}`),
    status: 'completed',
    truePositives: tp,
    falsePositives: fp,
    falseNegatives: fn,
    blockingTruePositives: tp,
    blockingFalsePositives: fp,
    expectedFindings: tp + fn,
    actualFindings: tp + fp,
    clean: tp + fn === 0,
    falseBlock: tp + fn === 0 && fp > 0,
    inlineComments: tp + fp,
    elapsedMs: 10,
    inputTokens: 2,
    outputTokens: 1,
  };
}

function makeReceipt(
  id: number,
  results: EvaluationCaseResult[],
  options: { config?: Config; status?: 'completed' | 'failed'; corpus?: string } = {},
): EvaluationReceipt {
  const configuration = options.config ?? baseConfig;
  const status = options.status ?? 'completed';
  const outcome = {
    status,
    metrics: status === 'completed' ? aggregateEvaluationScores(results) : null,
  };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash(options.corpus ?? 'corpus'),
    configurationDigest: evaluationDocumentDigest(configuration),
    configuration,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: hash('runner'),
    },
    baselineRunId: null,
    epoch: '1',
    outcome,
    results,
    evidenceDigest: evaluationDocumentDigest({
      outcome,
      results: [...results].sort((a, b) => a.caseId.localeCompare(b.caseId)),
    }),
    replayed: false,
  };
}

const evaluation = (receipt: EvaluationReceipt) => ({
  receipt,
  configuration: receipt.configuration as Config,
});

const mapping = (
  receipt: EvaluationReceipt,
  caseId: string,
  repository: string,
  pullRequestNumber: number,
  preset?: string,
) => ({
  evaluationRunId: receipt.runId,
  caseId,
  repository,
  pullRequestNumber,
  preset: preset ?? (receipt.configuration as Config).preset,
});

const costObservation = (receipt: EvaluationReceipt, caseId: string, actualMicros = 100) => ({
  evaluationRunId: receipt.runId,
  caseId,
  reviewRunId: `cost-${receipt.runId}-${caseId}`,
  completedAt: '2026-01-01T00:00:00Z',
  actualMicros,
});

const admission = (receipt: EvaluationReceipt, caseId: string, admittedAtMs = 100) => ({
  runId: receipt.runId,
  caseId,
  corpusDigest: receipt.corpusDigest,
  configurationDigest: receipt.configurationDigest,
  headDigest: receipt.results.find((item) => item.caseId === caseId)!.headDigest,
  admittedAtMs,
  failedAtMs: null,
});

const publication = (a: ReturnType<typeof admission>, publishedAtMs = 150) => ({
  runId: a.runId,
  caseId: a.caseId,
  corpusDigest: a.corpusDigest,
  configurationDigest: a.configurationDigest,
  headDigest: a.headDigest,
  receiptId: `pub-${a.runId}-${a.caseId}`,
  publishedAtMs,
  verified: true as const,
});

describe('preset quality by measurement coverage', () => {
  it('partitions mixed measurement availability, keeps unmapped misses separate, and reconciles to both source reports', () => {
    const r = makeReceipt(1, [
      caseResult('both-case', 4, 1, 0),
      caseResult('cost-case', 1, 0, 3),
      caseResult('latency-case', 2, 2, 1),
      caseResult('neither-case', 0, 1, 4),
      caseResult('unmapped-miss', 0, 0, 2),
    ]);
    const adBoth = admission(r, 'both-case');
    const adLatency = admission(r, 'latency-case');
    const input: PresetQualityByMeasurementCoverageInput = {
      evaluations: [evaluation(r)],
      mappings: [
        mapping(r, 'both-case', 'org/repo', 10),
        mapping(r, 'cost-case', 'org/repo', 11),
        mapping(r, 'latency-case', 'org/repo', 12),
        mapping(r, 'neither-case', 'org/repo', 13),
      ],
      observations: [costObservation(r, 'both-case', 0), costObservation(r, 'cost-case', 50)],
      admissions: [adBoth, adLatency],
      publications: [publication(adBoth, 140), publication(adLatency, 160)],
      asOfMs: 500,
      deadlineMs: 100,
    };

    const report = presetQualityByMeasurementCoverage(input);
    const findingRates = presetPrFindingRatesReport({
      evaluations: input.evaluations,
      mappings: input.mappings,
    });
    const overlap = presetPrMeasurementOverlap(input);

    expect(report.version).toBe(1);
    expect(report.groups).toHaveLength(1);
    const group = report.groups[0]!;
    const sourceRates = findingRates.groups[0]!;
    const sourceOverlap = overlap.groups[0]!;

    expect(group.byCoverage).toEqual({
      both: {
        pullRequests: 1,
        completedCases: 1,
        truePositives: 4,
        falsePositives: 1,
        falseNegatives: 0,
        precision: 4 / 5,
        recall: 1,
      },
      costOnly: {
        pullRequests: 1,
        completedCases: 1,
        truePositives: 1,
        falsePositives: 0,
        falseNegatives: 3,
        precision: 1,
        recall: 1 / 4,
      },
      latencyOnly: {
        pullRequests: 1,
        completedCases: 1,
        truePositives: 2,
        falsePositives: 2,
        falseNegatives: 1,
        precision: 0.5,
        recall: 2 / 3,
      },
      neither: {
        pullRequests: 1,
        completedCases: 1,
        truePositives: 0,
        falsePositives: 1,
        falseNegatives: 4,
        precision: 0,
        recall: 0,
      },
    });
    expect(group.unmapped).toEqual({
      completedCases: 1,
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 2,
      precision: null,
      recall: 0,
    });

    // Exact reconciliation to overlap PR counts
    const buckets = ['both', 'costOnly', 'latencyOnly', 'neither'] as const;
    for (const bucket of buckets) {
      expect(group.byCoverage[bucket].pullRequests).toBe(sourceOverlap.pullRequests[bucket]);
    }

    // Exact reconciliation to original finding rates report without multiplying rows
    const sumField = (
      field: 'completedCases' | 'truePositives' | 'falsePositives' | 'falseNegatives',
    ) =>
      buckets.reduce((sum, bucket) => sum + group.byCoverage[bucket][field], 0) +
      group.unmapped[field];

    expect(sumField('completedCases')).toBe(sourceRates.completedCases);
    expect(sumField('truePositives')).toBe(sourceRates.metrics?.truePositives);
    expect(sumField('falsePositives')).toBe(sourceRates.metrics?.falsePositives);
    expect(sumField('falseNegatives')).toBe(sourceRates.metrics?.falseNegatives);
    expect(group.incompleteMappingCount).toBe(sourceOverlap.incompleteMappingCount);
    expect(group.incompleteCostCoverage).toBe(sourceOverlap.incompleteCostCoverage);
  });

  it('aggregates repeated runs for the same PR without multiplying PR counts and pools ratios from summed counts', () => {
    const r1 = makeReceipt(1, [caseResult('c1', 1, 0, 0)]);
    const r2 = makeReceipt(2, [caseResult('c2', 1, 4, 3)]);
    const ad1 = admission(r1, 'c1');
    const report = presetQualityByMeasurementCoverage({
      evaluations: [evaluation(r1), evaluation(r2)],
      mappings: [mapping(r1, 'c1', 'org/repo', 7), mapping(r2, 'c2', 'org/repo', 7)],
      observations: [costObservation(r1, 'c1', 10), costObservation(r2, 'c2', 20)],
      admissions: [ad1],
      publications: [publication(ad1, 120)],
      asOfMs: 500,
      deadlineMs: 100,
    });

    const group = report.groups[0]!;
    // Both runs share PR org/repo#7 -> 1 unique PR, 2 completed cases, summed counts (NOT averaged ratios)
    expect(group.byCoverage.both).toEqual({
      pullRequests: 1,
      completedCases: 2,
      truePositives: 2,
      falsePositives: 4,
      falseNegatives: 3,
      precision: 2 / 6,
      recall: 2 / 5,
    });
    expect(group.byCoverage.costOnly).toEqual({
      pullRequests: 0,
      completedCases: 0,
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 0,
      precision: null,
      recall: null,
    });
    expect(group.completedCases).toBe(2);
    expect(group.completedRuns).toBe(2);
  });

  it('keeps identical PR numbers in different repositories strictly separate', () => {
    const r = makeReceipt(1, [caseResult('one', 2, 0, 0), caseResult('two', 0, 1, 3)]);
    const adOne = admission(r, 'one');
    const report = presetQualityByMeasurementCoverage({
      evaluations: [evaluation(r)],
      mappings: [mapping(r, 'one', 'org/one', 42), mapping(r, 'two', 'org/two', 42)],
      observations: [costObservation(r, 'one', 10)],
      admissions: [adOne],
      publications: [publication(adOne, 120)],
      asOfMs: 500,
      deadlineMs: 100,
    });

    const group = report.groups[0]!;
    expect(group.byCoverage.both).toEqual({
      pullRequests: 1,
      completedCases: 1,
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(group.byCoverage.neither).toEqual({
      pullRequests: 1,
      completedCases: 1,
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 3,
      precision: 0,
      recall: 0,
    });
  });

  it('retains null denominators for clean PRs and empty coverage groups', () => {
    const r = makeReceipt(1, [caseResult('clean', 0, 0, 0)]);
    const report = presetQualityByMeasurementCoverage({
      evaluations: [evaluation(r)],
      mappings: [mapping(r, 'clean', 'org/repo', 5)],
      observations: [],
      admissions: [],
      publications: [],
      asOfMs: 500,
      deadlineMs: 100,
    });

    const group = report.groups[0]!;
    expect(group.byCoverage.neither).toEqual({
      pullRequests: 1,
      completedCases: 1,
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 0,
      precision: null,
      recall: null,
    });
    expect(group.unmapped).toEqual({
      completedCases: 0,
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 0,
      precision: null,
      recall: null,
    });
  });

  it('isolates different preset versions and corpora into separate groups', () => {
    const v1 = makeReceipt(1, [caseResult('a', 1, 0, 0)]);
    const v2 = makeReceipt(2, [caseResult('b', 0, 0, 1)], {
      config: { ...baseConfig, presetVersion: '2' },
    });
    const otherCorpus = makeReceipt(3, [caseResult('c', 1, 1, 0)], { corpus: 'corpus-2' });

    const report = presetQualityByMeasurementCoverage({
      evaluations: [evaluation(v1), evaluation(v2), evaluation(otherCorpus)],
      mappings: [
        mapping(v1, 'a', 'org/repo', 1),
        mapping(v2, 'b', 'org/repo', 1),
        mapping(otherCorpus, 'c', 'org/repo', 1),
      ],
      observations: [costObservation(v1, 'a', 10)],
      admissions: [],
      publications: [],
      asOfMs: 500,
      deadlineMs: 100,
    });

    expect(report.groups).toHaveLength(3);
    const byKey = new Map(
      report.groups.map((g) => [`${g.corpusDigest}:${g.configuration.presetVersion}`, g]),
    );
    expect(byKey.get(`${hash('corpus')}:1`)?.byCoverage.costOnly.truePositives).toBe(1);
    expect(byKey.get(`${hash('corpus')}:2`)?.byCoverage.neither.falseNegatives).toBe(1);
    expect(byKey.get(`${hash('corpus-2')}:1`)?.byCoverage.neither.falsePositives).toBe(1);
  });

  it('rejects duplicate or conflicting mappings including repository casing conflicts', () => {
    const r = makeReceipt(1, [caseResult('a', 1, 0, 0), caseResult('b', 0, 1, 0)]);

    // Duplicate mapping for the same (runId, caseId) pointing to a different PR
    expect(() =>
      presetQualityByMeasurementCoverage({
        evaluations: [evaluation(r)],
        mappings: [mapping(r, 'a', 'org/repo', 1), mapping(r, 'a', 'org/repo', 2)],
        observations: [],
        admissions: [],
        publications: [],
        asOfMs: 500,
        deadlineMs: 100,
      }),
    ).toThrow();

    // Repository casing conflict for the same PR number within a group
    expect(() =>
      presetQualityByMeasurementCoverage({
        evaluations: [evaluation(r)],
        mappings: [mapping(r, 'a', 'ORG/Repo', 1), mapping(r, 'b', 'org/repo', 1)],
        observations: [],
        admissions: [],
        publications: [],
        asOfMs: 500,
        deadlineMs: 100,
      }),
    ).toThrow('Conflicting pull-request measurement mapping');

    // Wrong preset name
    expect(() =>
      presetQualityByMeasurementCoverage({
        evaluations: [evaluation(r)],
        mappings: [mapping(r, 'a', 'org/repo', 1, 'deep')],
        observations: [],
        admissions: [],
        publications: [],
        asOfMs: 500,
        deadlineMs: 100,
      }),
    ).toThrow();
  });

  it('rejects invalid input shapes, accessors, and proxies', () => {
    const r = makeReceipt(1, [caseResult('a', 1, 0, 0)]);
    const valid: PresetQualityByMeasurementCoverageInput = {
      evaluations: [evaluation(r)],
      mappings: [mapping(r, 'a', 'org/repo', 1)],
      observations: [],
      admissions: [],
      publications: [],
      asOfMs: 500,
      deadlineMs: 100,
    };

    const withGetter = { ...valid };
    Object.defineProperty(withGetter, 'mappings', {
      enumerable: true,
      get() {
        return valid.mappings;
      },
    });
    expect(() => presetQualityByMeasurementCoverage(withGetter)).toThrow(
      'Invalid preset quality by measurement coverage input',
    );

    expect(() => presetQualityByMeasurementCoverage(new Proxy(valid, {}))).toThrow(
      'Invalid preset quality by measurement coverage input',
    );

    expect(() => presetQualityByMeasurementCoverage({ ...valid, asOfMs: -1 })).toThrow(
      'Invalid preset quality by measurement coverage input',
    );
  });
});
