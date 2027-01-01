import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import type { GroupedReceiptInput } from '../src/grouped-receipt-report.js';
import {
  comparePresetCohorts,
  type PresetCohortSelector,
} from '../src/preset-cohort-comparison.js';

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
const selector = (corpusDigest: string, c: Config): PresetCohortSelector => ({
  corpusDigest,
  agent: c.agent,
  agentVersion: c.agentVersion,
  preset: c.preset,
  presetVersion: c.presetVersion,
  model: c.model,
  modelVersion: c.modelVersion,
});
const result = (
  caseId: string,
  head = `head:${caseId}`,
  overrides: Partial<EvaluationCaseResult> = {},
): EvaluationCaseResult => ({
  caseId,
  caseDigest: hash(`case:${caseId}`),
  headDigest: hash(head),
  resultDigest: hash(`result:${caseId}`),
  status: 'completed',
  truePositives: 1,
  falsePositives: 0,
  falseNegatives: 0,
  blockingTruePositives: 1,
  blockingFalsePositives: 0,
  expectedFindings: 1,
  actualFindings: 1,
  clean: false,
  falseBlock: false,
  inlineComments: 1,
  elapsedMs: 50,
  inputTokens: 2,
  outputTokens: 1,
  ...overrides,
});
function receipt(
  id: number,
  results: EvaluationCaseResult[],
  c = baseConfig,
  corpusDigest = hash('corpus'),
): EvaluationReceipt {
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(results) };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest,
    configurationDigest: evaluationDocumentDigest(c),
    configuration: c,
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
function failedReceipt(
  id: number,
  results: EvaluationCaseResult[],
  c = baseConfig,
  corpusDigest = hash('corpus'),
): EvaluationReceipt {
  const outcome = { status: 'failed' as const, metrics: null };
  return {
    ...receipt(id, results, c, corpusDigest),
    outcome,
    evidenceDigest: evaluationDocumentDigest({
      outcome,
      results: [...results].sort((a, b) => a.caseId.localeCompare(b.caseId)),
    }),
  };
}
const entry = (r: EvaluationReceipt, c = r.configuration as Config): GroupedReceiptInput => ({
  receipt: r,
  configuration: c,
});
const mapping = (
  r: EvaluationReceipt,
  caseId: string,
  pullRequestNumber: number,
  repository = 'example/repo',
) => ({
  evaluationRunId: r.runId,
  caseId,
  repository,
  pullRequestNumber,
  preset: (r.configuration as Config).preset,
});
const observation = (r: EvaluationReceipt, caseId: string, micros: number) => ({
  evaluationRunId: r.runId,
  caseId,
  reviewRunId: `review-${r.runId}-${caseId}`,
  completedAt: '2026-01-02T03:04:05Z',
  actualMicros: micros,
});
const admission = (r: EvaluationReceipt, item: EvaluationCaseResult, admittedAtMs = 100) => ({
  runId: r.runId,
  caseId: item.caseId,
  corpusDigest: r.corpusDigest,
  configurationDigest: r.configurationDigest,
  headDigest: item.headDigest,
  admittedAtMs,
  failedAtMs: null,
});
const publication = (a: ReturnType<typeof admission>, publishedAtMs = 160) => ({
  runId: a.runId,
  caseId: a.caseId,
  corpusDigest: a.corpusDigest,
  configurationDigest: a.configurationDigest,
  headDigest: a.headDigest,
  receiptId: `publication-${a.runId}-${a.caseId}`,
  publishedAtMs,
  verified: true as const,
});

describe('preset cohort comparison', () => {
  it('compares a legitimate version change side by side and stays deterministic under reordered inputs', () => {
    const v2Config: Config = { ...baseConfig, presetVersion: '2' };
    const r1 = receipt(1, [
      result('case-a', 'head:a', { inlineComments: 1 }),
      result('case-b', 'head:b', {
        truePositives: 0,
        falsePositives: 1,
        falseNegatives: 1,
        blockingTruePositives: 0,
        blockingFalsePositives: 1,
      }),
    ]);
    const r2 = receipt(
      2,
      [
        result('case-b', 'head:b', { truePositives: 1, falsePositives: 0, falseNegatives: 0 }),
        result('case-a', 'head:a', { inlineComments: 0 }),
      ],
      v2Config,
    );
    const admissions = [
      admission(r1, r1.results[0]!, 100),
      admission(r1, r1.results[1]!, 100),
      admission(r2, r2.results[0]!, 200),
      admission(r2, r2.results[1]!, 200),
    ];
    const publications = [
      publication(admissions[0]!, 100), // measured zero latency
      publication(admissions[1]!, 140),
      publication(admissions[2]!, 250),
      publication(admissions[3]!, 220),
    ];
    const baseInput = {
      baseline: selector(r1.corpusDigest, baseConfig),
      candidate: selector(r2.corpusDigest, v2Config),
      evaluations: [entry(r1), entry(r2, v2Config)],
      mappings: [
        mapping(r1, 'case-a', 10),
        mapping(r1, 'case-b', 11),
        mapping(r2, 'case-a', 10),
        mapping(r2, 'case-b', 11),
      ],
      observations: [
        observation(r1, 'case-a', 0),
        observation(r1, 'case-b', 0),
        observation(r2, 'case-a', 20),
        observation(r2, 'case-b', 30),
      ],
      admissions,
      publications,
      asOfMs: 500,
      deadlineMs: 100,
    };

    const report = comparePresetCohorts(baseInput);
    const reordered = comparePresetCohorts({
      ...baseInput,
      evaluations: [...baseInput.evaluations].reverse(),
      mappings: [...baseInput.mappings].reverse(),
      observations: [...baseInput.observations].reverse(),
      admissions: [...baseInput.admissions].reverse(),
      publications: [...baseInput.publications].reverse(),
    });

    expect(reordered).toEqual(report);
    expect(report.comparable).toBe(true);
    expect(report.reasons).toEqual([]);
    expect(report.revisions).toEqual({
      corpusDigestMatches: true,
      agentMatches: true,
      agentVersionMatches: true,
      modelMatches: true,
      modelVersionMatches: true,
      presetDistinct: true,
      allSharedRevisionsMatch: true,
    });
    expect(report.cohort.sameCompletedCaseAndHeadSet).toBe(true);
    expect(report.cohort.pullRequestMappingsMatch).toBe(true);
    expect(report.cohort.caseIds).toEqual(['case-a', 'case-b']);
    expect(report.incompleteRuns.hasIncompleteRuns).toBe(false);
    expect(report.baseline.presetVersion).toBe('1');
    expect(report.candidate.presetVersion).toBe('2');
    expect(report.sideBySide).not.toBeNull();
    expect(report.sideBySide?.baseline).toMatchObject({
      preset: 'standard',
      presetVersion: '1',
      quality: { truePositives: 1, falsePositives: 1, falseNegatives: 1, precision: 0.5 },
      inline: { inlineCommentsPerPr: 1 },
      cost: { status: 'measured', costPerPr: { totalActualMicros: 0 } },
      firstReview: {
        status: 'measured',
        missingAdmissionCount: 0,
        durationsMs: [0, 40],
      },
    });
    expect(report.sideBySide?.candidate).toMatchObject({
      preset: 'standard',
      presetVersion: '2',
      quality: { truePositives: 2, falsePositives: 0, falseNegatives: 0, precision: 1 },
      inline: { inlineCommentsPerPr: 0.5 },
      cost: { status: 'measured', costPerPr: { totalActualMicros: 50 } },
      firstReview: {
        status: 'measured',
        missingAdmissionCount: 0,
        durationsMs: [20, 50],
      },
    });
  });

  it('rejects identical counts with different heads and does not display side-by-side results', () => {
    const v2Config: Config = { ...baseConfig, presetVersion: '2' };
    const r1 = receipt(1, [result('case-a', 'head:a-v1'), result('case-b', 'head:b')]);
    const r2 = receipt(2, [result('case-a', 'head:a-v2'), result('case-b', 'head:b')], v2Config);
    const admissions = [
      admission(r1, r1.results[0]!),
      admission(r1, r1.results[1]!),
      admission(r2, r2.results[0]!),
      admission(r2, r2.results[1]!),
    ];
    const report = comparePresetCohorts({
      baseline: selector(r1.corpusDigest, baseConfig),
      candidate: selector(r2.corpusDigest, v2Config),
      evaluations: [entry(r1), entry(r2, v2Config)],
      mappings: [
        mapping(r1, 'case-a', 1),
        mapping(r1, 'case-b', 2),
        mapping(r2, 'case-a', 1),
        mapping(r2, 'case-b', 2),
      ],
      observations: [
        observation(r1, 'case-a', 10),
        observation(r1, 'case-b', 10),
        observation(r2, 'case-a', 10),
        observation(r2, 'case-b', 10),
      ],
      admissions,
      publications: admissions.map((a) => publication(a)),
      asOfMs: 500,
      deadlineMs: 100,
    });

    expect(report.comparable).toBe(false);
    expect(report.reasons).toEqual(['head_digest_mismatch']);
    expect(report.cohort.sameCompletedCaseAndHeadSet).toBe(false);
    expect(report.cohort.headDigestMismatches).toEqual(['case-a']);
    expect(report.sideBySide).toBeNull();
  });

  it('keeps one missing spend observation and missing latency distinct from measured zero', () => {
    const v2Config: Config = { ...baseConfig, presetVersion: '2' };
    const r1 = receipt(1, [result('case-a'), result('case-b')]);
    const r2 = receipt(2, [result('case-a'), result('case-b')], v2Config);
    const a1a = admission(r1, r1.results[0]!, 100);
    const a1b = admission(r1, r1.results[1]!, 100);
    const a2a = admission(r2, r2.results[0]!, 100);
    const a2b = admission(r2, r2.results[1]!, 100);

    const report = comparePresetCohorts({
      baseline: selector(r1.corpusDigest, baseConfig),
      candidate: selector(r2.corpusDigest, v2Config),
      evaluations: [entry(r1), entry(r2, v2Config)],
      mappings: [
        mapping(r1, 'case-a', 1),
        mapping(r1, 'case-b', 2),
        mapping(r2, 'case-a', 1),
        mapping(r2, 'case-b', 2),
      ],
      observations: [
        observation(r1, 'case-a', 0),
        observation(r1, 'case-b', 0),
        // candidate is missing observation for case-b
        observation(r2, 'case-a', 0),
      ],
      admissions: [a1a, a1b, a2a, a2b],
      // baseline has measured zero latency; candidate is missing publication for case-b
      publications: [publication(a1a, 100), publication(a1b, 100), publication(a2a, 120)],
      asOfMs: 500,
      deadlineMs: 100,
    });

    expect(report.comparable).toBe(true);
    expect(report.sideBySide?.baseline.cost).toMatchObject({
      status: 'measured',
      costPerPr: { totalActualMicros: 0 },
      coverage: { completedCases: 2, mappedCases: 2, observedCases: 2, complete: true },
    });
    expect(report.sideBySide?.baseline.firstReview).toMatchObject({
      status: 'measured',
      durationsMs: [0, 0],
      pending: 0,
    });
    expect(report.sideBySide?.candidate.cost).toMatchObject({
      status: 'not_measured',
      costPerPr: null,
      coverage: { completedCases: 2, mappedCases: 2, observedCases: 1, complete: false },
    });
    expect(report.sideBySide?.candidate.firstReview).toMatchObject({
      status: 'partial',
      durationsMs: [20],
      pending: 1,
      late: 1,
    });
  });

  it('detects missing cases without quietly intersecting the two samples', () => {
    const v2Config: Config = { ...baseConfig, presetVersion: '2' };
    const r1 = receipt(1, [result('case-a'), result('case-b')]);
    const r2 = receipt(2, [result('case-a')], v2Config);

    const report = comparePresetCohorts({
      baseline: selector(r1.corpusDigest, baseConfig),
      candidate: selector(r2.corpusDigest, v2Config),
      evaluations: [entry(r1), entry(r2, v2Config)],
      mappings: [mapping(r1, 'case-a', 1), mapping(r1, 'case-b', 2), mapping(r2, 'case-a', 1)],
      observations: [],
      admissions: [],
      publications: [],
      asOfMs: 500,
      deadlineMs: 100,
    });

    expect(report.comparable).toBe(false);
    expect(report.reasons).toEqual(['missing_cases']);
    expect(report.cohort.missingInCandidate).toEqual(['case-b']);
    expect(report.cohort.missingInBaseline).toEqual([]);
    expect(report.sideBySide).toBeNull();
  });

  it('detects duplicate cases across completed receipts within a preset cohort', () => {
    const v2Config: Config = { ...baseConfig, presetVersion: '2' };
    const r1a = receipt(1, [result('case-a')]);
    const r1b = receipt(2, [result('case-a')]);
    const r2 = receipt(3, [result('case-a')], v2Config);

    const report = comparePresetCohorts({
      baseline: selector(r1a.corpusDigest, baseConfig),
      candidate: selector(r2.corpusDigest, v2Config),
      evaluations: [entry(r1a), entry(r1b), entry(r2, v2Config)],
      mappings: [mapping(r1a, 'case-a', 1), mapping(r1b, 'case-a', 1), mapping(r2, 'case-a', 1)],
      observations: [],
      admissions: [],
      publications: [],
      asOfMs: 500,
      deadlineMs: 100,
    });

    expect(report.comparable).toBe(false);
    expect(report.reasons).toEqual(['duplicate_cases']);
    expect(report.cohort.duplicateCaseIds).toEqual({ baseline: ['case-a'], candidate: [] });
    expect(report.sideBySide).toBeNull();
  });

  it('detects mismatched PR mappings on otherwise matching cases', () => {
    const v2Config: Config = { ...baseConfig, presetVersion: '2' };
    const r1 = receipt(1, [result('case-a')]);
    const r2 = receipt(2, [result('case-a')], v2Config);

    const report = comparePresetCohorts({
      baseline: selector(r1.corpusDigest, baseConfig),
      candidate: selector(r2.corpusDigest, v2Config),
      evaluations: [entry(r1), entry(r2, v2Config)],
      mappings: [mapping(r1, 'case-a', 10), mapping(r2, 'case-a', 99)],
      observations: [],
      admissions: [],
      publications: [],
      asOfMs: 500,
      deadlineMs: 100,
    });

    expect(report.comparable).toBe(false);
    expect(report.reasons).toEqual(['pr_mapping_mismatch']);
    expect(report.cohort.sameCompletedCaseAndHeadSet).toBe(true);
    expect(report.cohort.pullRequestMappingsMatch).toBe(false);
    expect(report.cohort.pullRequestMappingMismatches).toEqual([
      {
        caseId: 'case-a',
        baseline: { repository: 'example/repo', pullRequestNumber: 10 },
        candidate: { repository: 'example/repo', pullRequestNumber: 99 },
      },
    ]);
    expect(report.sideBySide).toBeNull();
  });

  it('verifies corpus, agent, and model revisions independently and surfaces incomplete runs', () => {
    const mismatchedConfig: Config = {
      ...baseConfig,
      presetVersion: '2',
      agentVersion: '2',
      modelVersion: '2',
    };
    const r1 = receipt(1, [result('case-a')], baseConfig, hash('corpus-1'));
    const r2 = receipt(2, [result('case-a')], mismatchedConfig, hash('corpus-2'));
    const incomplete = failedReceipt(3, [result('case-b')], mismatchedConfig, hash('corpus-2'));

    const report = comparePresetCohorts({
      baseline: selector(r1.corpusDigest, baseConfig),
      candidate: selector(r2.corpusDigest, mismatchedConfig),
      evaluations: [entry(r1), entry(r2, mismatchedConfig), entry(incomplete, mismatchedConfig)],
      mappings: [mapping(r1, 'case-a', 1), mapping(r2, 'case-a', 1)],
      observations: [],
      admissions: [],
      publications: [],
      asOfMs: 500,
      deadlineMs: 100,
    });

    expect(report.comparable).toBe(false);
    expect(report.revisions).toEqual({
      corpusDigestMatches: false,
      agentMatches: true,
      agentVersionMatches: false,
      modelMatches: true,
      modelVersionMatches: false,
      presetDistinct: true,
      allSharedRevisionsMatch: false,
    });
    expect(report.incompleteRuns).toEqual({
      hasIncompleteRuns: true,
      baseline: [],
      candidate: [{ runId: incomplete.runId, status: 'failed' }],
    });
    expect(report.reasons).toEqual([
      'agent_version_mismatch',
      'corpus_digest_mismatch',
      'incomplete_runs',
      'model_version_mismatch',
    ]);
    expect(report.sideBySide).toBeNull();
  });

  it('rejects comparing a preset version with itself or selecting a missing cohort', () => {
    const r1 = receipt(1, [result('case-a')]);
    const sameSelector = selector(r1.corpusDigest, baseConfig);
    expect(() =>
      comparePresetCohorts({
        baseline: sameSelector,
        candidate: sameSelector,
        evaluations: [entry(r1)],
        mappings: [],
        observations: [],
        admissions: [],
        publications: [],
        asOfMs: 500,
        deadlineMs: 100,
      }),
    ).toThrow(/distinct/i);

    const missingConfig: Config = { ...baseConfig, presetVersion: '99' };
    expect(() =>
      comparePresetCohorts({
        baseline: sameSelector,
        candidate: selector(r1.corpusDigest, missingConfig),
        evaluations: [entry(r1)],
        mappings: [],
        observations: [],
        admissions: [],
        publications: [],
        asOfMs: 500,
        deadlineMs: 100,
      }),
    ).toThrow(/not found/i);
  });
});
