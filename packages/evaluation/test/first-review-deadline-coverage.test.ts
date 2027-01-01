import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationReceipt,
} from '@ctr/db';
import type { EvaluationCasePullRequestMapping } from '../src/baseline-cost-evidence.js';
import { firstReviewDeadlineCoverage } from '../src/first-review-deadline-coverage.js';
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

describe('first-review deadline coverage', () => {
  it('classifies a PR as late when its earliest verified review is late even if a later case is faster', () => {
    const r = receipt(1, [result('first-head', 'head-1'), result('rerun-head', 'head-2')]);
    const [firstHead, rerunHead] = r.results;
    const admFirst = admission(r, firstHead!, 100);
    const admRerun = admission(r, rerunHead!, 400);

    const report = firstReviewDeadlineCoverage({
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
    expect(group.deadlineCoverage).toEqual({
      asOfMs: 600,
      deadlineMs: 200,
      mappedPullRequests: 1,
      withinDeadlinePullRequests: 0,
      lateFirstReviewPullRequests: 1,
      noVerifiedPublicationPullRequests: 0,
      overlappingCaseCounts: {
        pending: 0,
        failed: 0,
        missingAdmission: 0,
        late: 1,
      },
      unresolvedMappingCount: 0,
      unresolvedMappings: [],
      withinDeadlineRatio: {
        numerator: 0,
        denominator: 1,
        denominatorLabel: 'mappedPullRequests',
        value: 0,
      },
      lateFirstReviewRatio: {
        numerator: 1,
        denominator: 1,
        denominatorLabel: 'mappedPullRequests',
        value: 1,
      },
      noVerifiedPublicationRatio: {
        numerator: 0,
        denominator: 1,
        denominatorLabel: 'mappedPullRequests',
        value: 0,
      },
    });
  });

  it('treats a verified first review exactly at the deadline as within deadline', () => {
    const r = receipt(2, [
      result('exact', 'head-exact'),
      result('over-by-one', 'head-over'),
      result('pending-exact', 'head-pending'),
    ]);
    const [exact, overByOne, pendingExact] = r.results;
    const admExact = admission(r, exact!, 100);
    const admOver = admission(r, overByOne!, 100);
    const admPending = admission(r, pendingExact!, 100);

    const report = firstReviewDeadlineCoverage({
      receipts: [entry(r)],
      admissions: [admExact, admOver, admPending],
      publications: [
        publication(admExact, 'pub-exact', 300),
        publication(admOver, 'pub-over', 301),
      ],
      mappings: [
        mapping(r, exact!, 'org/repo', 1),
        mapping(r, overByOne!, 'org/repo', 2),
        mapping(r, pendingExact!, 'org/repo', 3),
      ],
      asOfMs: 300,
      deadlineMs: 200,
    });

    const coverage = report.groups[0]!.deadlineCoverage;
    expect(coverage.mappedPullRequests).toBe(3);
    expect(coverage.withinDeadlinePullRequests).toBe(1);
    expect(coverage.lateFirstReviewPullRequests).toBe(0);
    expect(coverage.noVerifiedPublicationPullRequests).toBe(2);
    expect(coverage.overlappingCaseCounts).toEqual({
      pending: 2,
      failed: 0,
      missingAdmission: 0,
      late: 0,
    });
    expect(coverage.withinDeadlineRatio).toEqual({
      numerator: 1,
      denominator: 3,
      denominatorLabel: 'mappedPullRequests',
      value: 1 / 3,
    });
    expect(coverage.noVerifiedPublicationRatio).toEqual({
      numerator: 2,
      denominator: 3,
      denominatorLabel: 'mappedPullRequests',
      value: 2 / 3,
    });
  });

  it('recomputes coverage deterministically as the supplied cutoff changes', () => {
    const r = receipt(3, [
      result('on-time-later', 'head-1'),
      result('late-later', 'head-2'),
      result('fails-later', 'head-3'),
    ]);
    const [onTimeLater, lateLater, failsLater] = r.results;
    const adm1 = admission(r, onTimeLater!, 100);
    const adm2 = admission(r, lateLater!, 100);
    const adm3 = admission(r, failsLater!, 100, 350);

    const common = {
      receipts: [entry(r)],
      admissions: [adm1, adm2, adm3],
      publications: [publication(adm1, 'pub-1', 250), publication(adm2, 'pub-2', 400)],
      mappings: [
        mapping(r, onTimeLater!, 'org/repo', 10),
        mapping(r, lateLater!, 'org/repo', 20),
        mapping(r, failsLater!, 'org/repo', 30),
      ],
      deadlineMs: 200,
    };

    const early = firstReviewDeadlineCoverage({ ...common, asOfMs: 249 }).groups[0]!
      .deadlineCoverage;
    expect(early.withinDeadlinePullRequests).toBe(0);
    expect(early.lateFirstReviewPullRequests).toBe(0);
    expect(early.noVerifiedPublicationPullRequests).toBe(3);
    expect(early.overlappingCaseCounts).toEqual({
      pending: 3,
      failed: 0,
      missingAdmission: 0,
      late: 0,
    });

    const middle = firstReviewDeadlineCoverage({ ...common, asOfMs: 300 }).groups[0]!
      .deadlineCoverage;
    expect(middle.withinDeadlinePullRequests).toBe(1);
    expect(middle.lateFirstReviewPullRequests).toBe(0);
    expect(middle.noVerifiedPublicationPullRequests).toBe(2);
    expect(middle.overlappingCaseCounts).toEqual({
      pending: 2,
      failed: 0,
      missingAdmission: 0,
      late: 0,
    });

    const final = firstReviewDeadlineCoverage({ ...common, asOfMs: 400 }).groups[0]!
      .deadlineCoverage;
    expect(final.withinDeadlinePullRequests).toBe(1);
    expect(final.lateFirstReviewPullRequests).toBe(1);
    expect(final.noVerifiedPublicationPullRequests).toBe(1);
    expect(final.overlappingCaseCounts).toEqual({
      pending: 0,
      failed: 1,
      missingAdmission: 0,
      late: 2,
    });
    expect(final.withinDeadlineRatio).toEqual({
      numerator: 1,
      denominator: 3,
      denominatorLabel: 'mappedPullRequests',
      value: 1 / 3,
    });
    expect(final.lateFirstReviewRatio).toEqual({
      numerator: 1,
      denominator: 3,
      denominatorLabel: 'mappedPullRequests',
      value: 1 / 3,
    });
    expect(final.noVerifiedPublicationRatio).toEqual({
      numerator: 1,
      denominator: 3,
      denominatorLabel: 'mappedPullRequests',
      value: 1 / 3,
    });
  });

  it('preserves overlapping pending, failed, and missing admission case counts without inflating distinct PR counts', () => {
    const r = receipt(4, [
      result('pr1-pending', 'head-1p'),
      result('pr1-failed', 'head-1f'),
      result('pr1-missing', 'head-1m'),
      result('pr2-failed-only', 'head-2f'),
      result('pr2-pending-only', 'head-2p'),
      result('pr3-ok-with-pending', 'head-3ok'),
      result('pr3-extra-pending', 'head-3p'),
      result('unmapped', 'head-u'),
    ]);
    const [p1p, p1f, p1m, p2f, p2p, p3ok, p3p, unmapped] = r.results;
    const adm1p = admission(r, p1p!, 100);
    const adm1f = admission(r, p1f!, 100, 150);
    const adm2f = admission(r, p2f!, 100, 180);
    const adm2p = admission(r, p2p!, 100);
    const adm3ok = admission(r, p3ok!, 100);
    const adm3p = admission(r, p3p!, 100);
    const admUnmapped = admission(r, unmapped!, 100);

    const report = firstReviewDeadlineCoverage({
      receipts: [entry(r)],
      admissions: [adm1p, adm1f, adm2f, adm2p, adm3ok, adm3p, admUnmapped],
      publications: [publication(adm3ok, 'pub-3', 190), publication(admUnmapped, 'pub-u', 120)],
      mappings: [
        mapping(r, p1p!, 'org/repo', 1),
        mapping(r, p1f!, 'org/repo', 1),
        mapping(r, p1m!, 'org/repo', 1),
        mapping(r, p2f!, 'org/repo', 2),
        mapping(r, p2p!, 'org/repo', 2),
        mapping(r, p3ok!, 'org/repo', 3),
        mapping(r, p3p!, 'org/repo', 3),
      ],
      asOfMs: 500,
      deadlineMs: 200,
    });

    const coverage = report.groups[0]!.deadlineCoverage;
    expect(coverage.mappedPullRequests).toBe(3);
    expect(coverage.withinDeadlinePullRequests).toBe(1);
    expect(coverage.lateFirstReviewPullRequests).toBe(0);
    expect(coverage.noVerifiedPublicationPullRequests).toBe(2);
    expect(
      coverage.withinDeadlinePullRequests +
        coverage.lateFirstReviewPullRequests +
        coverage.noVerifiedPublicationPullRequests,
    ).toBe(coverage.mappedPullRequests);
    expect(coverage.overlappingCaseCounts).toEqual({
      pending: 3,
      failed: 2,
      missingAdmission: 1,
      late: 5,
    });
    expect(coverage.unresolvedMappingCount).toBe(1);
    expect(coverage.unresolvedMappings).toEqual([
      {
        runId: r.runId,
        caseId: 'unmapped',
        headDigest: unmapped!.headDigest,
      },
    ]);
    expect(coverage.withinDeadlineRatio).toEqual({
      numerator: 1,
      denominator: 3,
      denominatorLabel: 'mappedPullRequests',
      value: 1 / 3,
    });
  });

  it('returns null ratio values and separate unresolved mappings when there are no mapped PRs', () => {
    const r = receipt(5, [result('unmapped-1', 'head-u1')]);
    const item = r.results[0]!;
    const adm = admission(r, item, 100);

    const report = firstReviewDeadlineCoverage({
      receipts: [entry(r)],
      admissions: [adm],
      publications: [publication(adm, 'pub-u1', 150)],
      mappings: [],
      asOfMs: 500,
      deadlineMs: 200,
    });

    expect(report.groups[0]!.deadlineCoverage).toEqual({
      asOfMs: 500,
      deadlineMs: 200,
      mappedPullRequests: 0,
      withinDeadlinePullRequests: 0,
      lateFirstReviewPullRequests: 0,
      noVerifiedPublicationPullRequests: 0,
      overlappingCaseCounts: {
        pending: 0,
        failed: 0,
        missingAdmission: 0,
        late: 0,
      },
      unresolvedMappingCount: 1,
      unresolvedMappings: [
        {
          runId: r.runId,
          caseId: 'unmapped-1',
          headDigest: item.headDigest,
        },
      ],
      withinDeadlineRatio: {
        numerator: 0,
        denominator: 0,
        denominatorLabel: 'mappedPullRequests',
        value: null,
      },
      lateFirstReviewRatio: {
        numerator: 0,
        denominator: 0,
        denominatorLabel: 'mappedPullRequests',
        value: null,
      },
      noVerifiedPublicationRatio: {
        numerator: 0,
        denominator: 0,
        denominatorLabel: 'mappedPullRequests',
        value: null,
      },
    });
  });
});
