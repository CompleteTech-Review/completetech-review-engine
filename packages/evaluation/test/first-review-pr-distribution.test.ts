import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationReceipt,
} from '@ctr/db';
import type { EvaluationCasePullRequestMapping } from '../src/baseline-cost-evidence.js';
import { firstReviewPrDistribution } from '../src/first-review-pr-distribution.js';
import type { GroupedReceiptInput } from '../src/grouped-receipt-report.js';
import { aggregateEvaluationScores } from '../src/scoring.js';

const hash = (s: string) => evaluationDocumentDigest(s);
const baseConfig = {
  mode: 'recorded-reference-v1' as const,
  agent: 'reviewer',
  agentVersion: '1',
  preset: 'preset-a',
  presetVersion: '1',
  model: 'model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};

const result = (caseId: string, head = `head:${caseId}`): EvaluationCaseResult => ({
  caseId,
  caseDigest: hash(`case:${caseId}`),
  headDigest: hash(head),
  resultDigest: hash(`result:${caseId}`),
  status: 'completed',
  truePositives: 0,
  falsePositives: 0,
  falseNegatives: 0,
  blockingTruePositives: 0,
  blockingFalsePositives: 0,
  expectedFindings: 0,
  actualFindings: 0,
  clean: true,
  falseBlock: false,
  inlineComments: 0,
  elapsedMs: 99999,
  inputTokens: 0,
  outputTokens: 0,
});

function receipt(
  id: number,
  results: EvaluationCaseResult[],
  c = baseConfig,
  corpusName = 'corpus',
): EvaluationReceipt {
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(results) };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash(corpusName),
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

const entry = (r: EvaluationReceipt): GroupedReceiptInput => ({
  receipt: r,
  configuration: r.configuration as typeof baseConfig,
});

const admission = (
  r: EvaluationReceipt,
  item: EvaluationCaseResult,
  admittedAtMs = 100,
  failedAtMs: number | null = null,
) => ({
  runId: r.runId,
  caseId: item.caseId,
  corpusDigest: r.corpusDigest,
  configurationDigest: r.configurationDigest,
  headDigest: item.headDigest,
  admittedAtMs,
  failedAtMs,
});

const publication = (
  a: ReturnType<typeof admission>,
  receiptId: string,
  publishedAtMs: number,
) => ({
  runId: a.runId,
  caseId: a.caseId,
  corpusDigest: a.corpusDigest,
  configurationDigest: a.configurationDigest,
  headDigest: a.headDigest,
  receiptId,
  publishedAtMs,
  verified: true as const,
});

const mapping = (
  r: EvaluationReceipt,
  item: EvaluationCaseResult,
  repository: string,
  pullRequestNumber: number,
): EvaluationCasePullRequestMapping => ({
  evaluationRunId: r.runId,
  caseId: item.caseId,
  repository,
  pullRequestNumber,
  preset: (r.configuration as typeof baseConfig).preset,
});

describe('first-review PR distribution', () => {
  it('uses the slower first publication and ignores a faster rerun on the same PR', () => {
    const r = receipt(1, [result('first-head', 'head-1'), result('rerun-head', 'head-2')]);
    const [firstHead, rerunHead] = r.results;
    const admFirst = admission(r, firstHead!, 100);
    const admRerun = admission(r, rerunHead!, 400);

    const report = firstReviewPrDistribution({
      receipts: [entry(r)],
      admissions: [admFirst, admRerun],
      publications: [
        publication(admFirst, 'pub-first', 350),
        publication(admRerun, 'pub-rerun', 420),
      ],
      mappings: [mapping(r, firstHead!, 'org/repo', 42), mapping(r, rerunHead!, 'org/repo', 42)],
      asOfMs: 600,
      deadlineMs: 200,
    });

    const group = report.groups[0]!;
    expect(group.timeToFirstReview).toBeNull();
    expect(group.timeToFirstReviewStatus).toBe('not_measured');
    expect(group.firstReview.durationsMs).toEqual([20, 250]);
    expect(group.pullRequestLatency[0]?.earliestVerifiedReview).toEqual({
      runId: r.runId,
      caseId: 'first-head',
      headDigest: firstHead!.headDigest,
      receiptId: 'pub-first',
      admittedAtMs: 100,
      publishedAtMs: 350,
      durationMs: 250,
      late: true,
    });
    expect(group.pullRequestDistribution).toEqual({
      rankConvention: 'nearest-rank',
      totalPullRequests: 1,
      measuredPullRequests: 1,
      unobservedPullRequests: 0,
      pendingPullRequests: 0,
      failedPullRequests: 0,
      latePullRequests: 1,
      missingAdmissionPullRequests: 0,
      unresolvedMappingCount: 0,
      durationsMs: [250],
      percentilesMs: {
        p50Ms: 250,
        p95Ms: 250,
        p99Ms: 250,
        minMs: 250,
        maxMs: 250,
      },
    });
  });

  it('keeps identical PR numbers across repositories separate in counts and percentiles', () => {
    const r = receipt(2, [
      result('alpha-10', 'head-a10'),
      result('beta-10', 'head-b10'),
      result('gamma-10', 'head-g10'),
    ]);
    const [alpha, beta, gamma] = r.results;
    const admA = admission(r, alpha!, 100);
    const admB = admission(r, beta!, 100);
    const admG = admission(r, gamma!, 100);

    const report = firstReviewPrDistribution({
      receipts: [entry(r)],
      admissions: [admA, admB, admG],
      publications: [
        publication(admA, 'pub-a', 150),
        publication(admB, 'pub-b', 250),
        publication(admG, 'pub-g', 400),
      ],
      mappings: [
        mapping(r, beta!, 'org/beta', 10),
        mapping(r, gamma!, 'org/gamma', 10),
        mapping(r, alpha!, 'org/alpha', 10),
      ],
      asOfMs: 500,
      deadlineMs: 200,
    });

    expect(report.groups[0]!.pullRequestDistribution).toEqual({
      rankConvention: 'nearest-rank',
      totalPullRequests: 3,
      measuredPullRequests: 3,
      unobservedPullRequests: 0,
      pendingPullRequests: 0,
      failedPullRequests: 0,
      latePullRequests: 1,
      missingAdmissionPullRequests: 0,
      unresolvedMappingCount: 0,
      durationsMs: [50, 150, 300],
      percentilesMs: {
        p50Ms: 150,
        p95Ms: 300,
        p99Ms: 300,
        minMs: 50,
        maxMs: 300,
      },
    });
  });

  it('deduplicates publication retries and preserves the earliest verified receipt per PR', () => {
    const r = receipt(3, [result('case-1', 'head-1')]);
    const item = r.results[0]!;
    const adm = admission(r, item, 100);
    const retry = publication(adm, 'retry-late', 320);

    const report = firstReviewPrDistribution({
      receipts: [entry(r)],
      admissions: [adm],
      publications: [retry, retry, publication(adm, 'first-ok', 175)],
      mappings: [mapping(r, item, 'org/repo', 7)],
      asOfMs: 500,
      deadlineMs: 100,
    });

    expect(report.groups[0]!.pullRequestDistribution).toEqual({
      rankConvention: 'nearest-rank',
      totalPullRequests: 1,
      measuredPullRequests: 1,
      unobservedPullRequests: 0,
      pendingPullRequests: 0,
      failedPullRequests: 0,
      latePullRequests: 0,
      missingAdmissionPullRequests: 0,
      unresolvedMappingCount: 0,
      durationsMs: [75],
      percentilesMs: {
        p50Ms: 75,
        p95Ms: 75,
        p99Ms: 75,
        minMs: 75,
        maxMs: 75,
      },
    });
    expect(report.groups[0]!.pullRequestLatency[0]?.earliestVerifiedReview?.receiptId).toBe(
      'first-ok',
    );
  });

  it('breaks simultaneous publication timestamps deterministically using the existing tie break', () => {
    const r = receipt(4, [result('case-b', 'head-b'), result('case-a', 'head-a')]);
    const [caseB, caseA] = r.results;
    const admB = admission(r, caseB!, 100);
    const admA = admission(r, caseA!, 120);

    const report = firstReviewPrDistribution({
      receipts: [entry(r)],
      admissions: [admB, admA],
      publications: [
        publication(admA, 'pub-a', 250),
        publication(admB, 'pub-b', 250),
        publication(admB, 'pub-a', 250),
      ],
      mappings: [mapping(r, caseB!, 'org/repo', 15), mapping(r, caseA!, 'org/repo', 15)],
      asOfMs: 500,
      deadlineMs: 200,
    });

    const earliest = report.groups[0]!.pullRequestLatency[0]?.earliestVerifiedReview;
    expect(earliest).toEqual({
      runId: r.runId,
      caseId: 'case-b',
      headDigest: caseB!.headDigest,
      receiptId: 'pub-a',
      admittedAtMs: 100,
      publishedAtMs: 250,
      durationMs: 150,
      late: false,
    });
    expect(report.groups[0]!.pullRequestDistribution.durationsMs).toEqual([150]);
  });

  it('includes samples at or before the cutoff and keeps post-cutoff publications pending', () => {
    const r = receipt(5, [
      result('at-cutoff', 'head-at'),
      result('after-cutoff', 'head-after'),
      result('failed-before', 'head-failed'),
      result('unmapped', 'head-unmapped'),
      result('missing-adm', 'head-missing'),
    ]);
    const [atCutoff, afterCutoff, failedBefore, unmapped, missingAdm] = r.results;
    const admAt = admission(r, atCutoff!, 100);
    const admAfter = admission(r, afterCutoff!, 120);
    const admFailed = admission(r, failedBefore!, 100, 180);
    const admUnmapped = admission(r, unmapped!, 100);

    const report = firstReviewPrDistribution({
      receipts: [entry(r)],
      admissions: [admAt, admAfter, admFailed, admUnmapped],
      publications: [
        publication(admAt, 'pub-at', 500),
        publication(admAfter, 'pub-after', 501),
        publication(admUnmapped, 'pub-unmapped', 150),
      ],
      mappings: [
        mapping(r, atCutoff!, 'org/repo', 1),
        mapping(r, afterCutoff!, 'org/repo', 2),
        mapping(r, failedBefore!, 'org/repo', 3),
        mapping(r, missingAdm!, 'org/repo', 4),
      ],
      asOfMs: 500,
      deadlineMs: 200,
    });

    const group = report.groups[0]!;
    expect(group.firstReview).toEqual({
      sampleCount: 4,
      pending: 1,
      failed: 1,
      late: 3,
      durationsMs: [50, 400],
    });
    expect(group.missingAdmissionCount).toBe(1);
    expect(group.unresolvedMappings).toEqual([
      {
        runId: r.runId,
        caseId: 'unmapped',
        headDigest: unmapped!.headDigest,
      },
    ]);
    expect(group.pullRequestDistribution).toEqual({
      rankConvention: 'nearest-rank',
      totalPullRequests: 4,
      measuredPullRequests: 1,
      unobservedPullRequests: 3,
      pendingPullRequests: 1,
      failedPullRequests: 1,
      latePullRequests: 3,
      missingAdmissionPullRequests: 1,
      unresolvedMappingCount: 1,
      durationsMs: [400],
      percentilesMs: {
        p50Ms: 400,
        p95Ms: 400,
        p99Ms: 400,
        minMs: 400,
        maxMs: 400,
      },
    });
  });

  it('reports null percentiles for a wholly unobserved group without inventing fast reviews', () => {
    const r = receipt(6, [result('pending-only', 'head-p'), result('failed-only', 'head-f')]);
    const [pendingOnly, failedOnly] = r.results;
    const admP = admission(r, pendingOnly!, 100);
    const admF = admission(r, failedOnly!, 100, 150);

    const report = firstReviewPrDistribution({
      receipts: [entry(r)],
      admissions: [admP, admF],
      publications: [],
      mappings: [mapping(r, pendingOnly!, 'org/repo', 1), mapping(r, failedOnly!, 'org/repo', 2)],
      asOfMs: 500,
      deadlineMs: 200,
    });

    expect(report.groups[0]!.pullRequestDistribution).toEqual({
      rankConvention: 'nearest-rank',
      totalPullRequests: 2,
      measuredPullRequests: 0,
      unobservedPullRequests: 2,
      pendingPullRequests: 1,
      failedPullRequests: 1,
      latePullRequests: 2,
      missingAdmissionPullRequests: 0,
      unresolvedMappingCount: 0,
      durationsMs: [],
      percentilesMs: null,
    });
  });

  it('computes nearest-rank percentiles and separates versioned preset, model, agent, and corpus groups', () => {
    const casesA = Array.from({ length: 20 }, (_, i) =>
      result(`c-${String(i + 1).padStart(2, '0')}`, `head-a-${i + 1}`),
    );
    const receiptA = receipt(7, casesA, baseConfig, 'corpus-a');
    const admissionsA = casesA.map((c) => admission(receiptA, c, 0));
    const publicationsA = admissionsA.map((adm, i) =>
      publication(adm, `pub-${i + 1}`, (i + 1) * 10),
    );
    const mappingsA = casesA.map((c, i) => mapping(receiptA, c, 'org/repo', i + 1));

    const configB = {
      ...baseConfig,
      agentVersion: '2',
      presetVersion: '2',
      modelVersion: '2',
    };
    const caseB = result('other', 'head-b-1');
    const receiptB = receipt(8, [caseB], configB, 'corpus-b');
    const admB = admission(receiptB, caseB, 100);

    const report = firstReviewPrDistribution({
      receipts: [entry(receiptA), entry(receiptB)],
      admissions: [...admissionsA, admB],
      publications: [...publicationsA, publication(admB, 'pub-b', 180)],
      mappings: [...mappingsA, mapping(receiptB, caseB, 'org/repo', 1)],
      asOfMs: 500,
      deadlineMs: 150,
    });

    const groupA = report.groups.find((g) => g.configuration.presetVersion === '1')!;
    const groupB = report.groups.find((g) => g.configuration.presetVersion === '2')!;
    expect(groupA.pullRequestDistribution.percentilesMs).toEqual({
      p50Ms: 100,
      p95Ms: 190,
      p99Ms: 200,
      minMs: 10,
      maxMs: 200,
    });
    expect(groupA.pullRequestDistribution.latePullRequests).toBe(5);
    expect(groupB.pullRequestDistribution.percentilesMs).toEqual({
      p50Ms: 80,
      p95Ms: 80,
      p99Ms: 80,
      minMs: 80,
      maxMs: 80,
    });
    expect(groupB.pullRequestDistribution.totalPullRequests).toBe(1);
    expect(groupB.pullRequestDistribution.measuredPullRequests).toBe(1);
  });
});
