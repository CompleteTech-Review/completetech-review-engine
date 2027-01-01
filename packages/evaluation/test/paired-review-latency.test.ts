import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationReceipt,
} from '@ctr/db';
import type { EvaluationCasePullRequestMapping } from '../src/baseline-cost-evidence.js';
import type { GroupedReceiptInput } from '../src/grouped-receipt-report.js';
import { pairedReviewLatency } from '../src/paired-review-latency.js';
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
const rightConfig = {
  ...baseConfig,
  presetVersion: '2',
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

const selector = (r: EvaluationReceipt) => ({
  corpusDigest: r.corpusDigest,
  configuration: r.configuration as typeof baseConfig,
});

describe('paired review latency', () => {
  it('exposes divergent PR outcomes when aggregate latency is equal', () => {
    const leftCases = [result('pr-1', 'head-1'), result('pr-2', 'head-2')];
    const rightCases = [result('pr-1', 'head-1'), result('pr-2', 'head-2')];
    const leftReceipt = receipt(1, leftCases, baseConfig);
    const rightReceipt = receipt(2, rightCases, rightConfig);

    const leftAdm1 = admission(leftReceipt, leftCases[0]!, 100);
    const leftAdm2 = admission(leftReceipt, leftCases[1]!, 100);
    const rightAdm1 = admission(rightReceipt, rightCases[0]!, 100);
    const rightAdm2 = admission(rightReceipt, rightCases[1]!, 100);

    const report = pairedReviewLatency({
      receipts: [entry(leftReceipt), entry(rightReceipt)],
      admissions: [leftAdm1, leftAdm2, rightAdm1, rightAdm2],
      publications: [
        publication(leftAdm1, 'l-1', 200), // 100ms
        publication(leftAdm2, 'l-2', 400), // 300ms
        publication(rightAdm1, 'r-1', 350), // 250ms
        publication(rightAdm2, 'r-2', 250), // 150ms
      ],
      mappings: [
        mapping(leftReceipt, leftCases[0]!, 'Org/Repo', 1),
        mapping(leftReceipt, leftCases[1]!, 'Org/Repo', 2),
        mapping(rightReceipt, rightCases[0]!, 'org/repo', 1),
        mapping(rightReceipt, rightCases[1]!, 'org/repo', 2),
      ],
      asOfMs: 600,
      deadlineMs: 500,
      left: selector(leftReceipt),
      right: selector(rightReceipt),
    });

    const leftSum = report.left.evidence.firstReview.durationsMs.reduce((a, b) => a + b, 0);
    const rightSum = report.right.evidence.firstReview.durationsMs.reduce((a, b) => a + b, 0);
    expect(leftSum).toBe(400);
    expect(rightSum).toBe(400);
    expect(report.counts).toEqual({
      paired: 2,
      mismatchedHeads: 0,
      missingLeft: 0,
      missingRight: 0,
      unobserved: 0,
    });
    expect(report.paired).toEqual([
      {
        repository: 'org/repo',
        pullRequestNumber: 1,
        headDigest: hash('head-1'),
        leftDurationMs: 100,
        rightDurationMs: 250,
        deltaMs: 150,
        left: {
          runId: leftReceipt.runId,
          caseId: 'pr-1',
          headDigest: hash('head-1'),
          receiptId: 'l-1',
          admittedAtMs: 100,
          publishedAtMs: 200,
          durationMs: 100,
          late: false,
        },
        right: {
          runId: rightReceipt.runId,
          caseId: 'pr-1',
          headDigest: hash('head-1'),
          receiptId: 'r-1',
          admittedAtMs: 100,
          publishedAtMs: 350,
          durationMs: 250,
          late: false,
        },
      },
      {
        repository: 'org/repo',
        pullRequestNumber: 2,
        headDigest: hash('head-2'),
        leftDurationMs: 300,
        rightDurationMs: 150,
        deltaMs: -150,
        left: {
          runId: leftReceipt.runId,
          caseId: 'pr-2',
          headDigest: hash('head-2'),
          receiptId: 'l-2',
          admittedAtMs: 100,
          publishedAtMs: 400,
          durationMs: 300,
          late: false,
        },
        right: {
          runId: rightReceipt.runId,
          caseId: 'pr-2',
          headDigest: hash('head-2'),
          receiptId: 'r-2',
          admittedAtMs: 100,
          publishedAtMs: 250,
          durationMs: 150,
          late: false,
        },
      },
    ]);
    expect(report.left.evidence.timeToFirstReview).toBeNull();
    expect(report.left.evidence.timeToFirstReviewStatus).toBe('not_measured');
    expect(report.right.evidence.timeToFirstReview).toBeNull();
    expect(report.right.evidence.timeToFirstReviewStatus).toBe('not_measured');
  });

  it('breaks tied publication timestamps deterministically across replay and input order', () => {
    const leftCases = [result('case-b', 'head-shared'), result('case-a', 'head-shared')];
    const rightCases = [result('case-r', 'head-shared')];
    const leftReceipt = receipt(3, leftCases, baseConfig);
    const rightReceipt = receipt(4, rightCases, rightConfig);

    const leftAdmB = admission(leftReceipt, leftCases[0]!, 100);
    const leftAdmA = admission(leftReceipt, leftCases[1]!, 120);
    const rightAdm = admission(rightReceipt, rightCases[0]!, 100);

    const pubLA = publication(leftAdmA, 'pub-a', 250);
    const pubLB = publication(leftAdmB, 'pub-b', 250);
    const pubLBA = publication(leftAdmB, 'pub-a', 250);
    const pubR1 = publication(rightAdm, 'pub-r2', 300);
    const pubR2 = publication(rightAdm, 'pub-r1', 300);

    const input1 = {
      receipts: [entry(leftReceipt), entry(rightReceipt)],
      admissions: [leftAdmB, leftAdmA, rightAdm],
      publications: [pubLA, pubLB, pubLBA, pubR1, pubR2],
      mappings: [
        mapping(leftReceipt, leftCases[0]!, 'org/repo', 15),
        mapping(leftReceipt, leftCases[1]!, 'org/repo', 15),
        mapping(rightReceipt, rightCases[0]!, 'org/repo', 15),
      ],
      asOfMs: 500,
      deadlineMs: 200,
      left: selector(leftReceipt),
      right: selector(rightReceipt),
    };

    const input2 = {
      ...input1,
      receipts: [entry(rightReceipt), entry(leftReceipt)],
      admissions: [rightAdm, leftAdmA, leftAdmB],
      publications: [pubR2, pubLBA, pubR1, pubLB, pubLA],
      mappings: [
        mapping(rightReceipt, rightCases[0]!, 'org/repo', 15),
        mapping(leftReceipt, leftCases[1]!, 'org/repo', 15),
        mapping(leftReceipt, leftCases[0]!, 'org/repo', 15),
      ],
    };

    const report1 = pairedReviewLatency(input1);
    const report2 = pairedReviewLatency(input2);

    expect(report1).toEqual(report2);
    expect(report1.paired).toHaveLength(1);
    expect(report1.paired[0]!.left.caseId).toBe('case-b');
    expect(report1.paired[0]!.left.receiptId).toBe('pub-a');
    expect(report1.paired[0]!.right.receiptId).toBe('pub-r1');
    expect(report1.paired[0]!.leftDurationMs).toBe(150);
    expect(report1.paired[0]!.rightDurationMs).toBe(200);
    expect(report1.paired[0]!.deltaMs).toBe(50);
  });

  it('pairs late verified reviews with their actual durations and late flags', () => {
    const leftCase = result('late-case', 'head-late');
    const rightCase = result('late-case', 'head-late');
    const leftReceipt = receipt(5, [leftCase], baseConfig);
    const rightReceipt = receipt(6, [rightCase], rightConfig);

    const leftAdm = admission(leftReceipt, leftCase, 100);
    const rightAdm = admission(rightReceipt, rightCase, 100);

    const report = pairedReviewLatency({
      receipts: [entry(leftReceipt), entry(rightReceipt)],
      admissions: [leftAdm, rightAdm],
      publications: [
        publication(leftAdm, 'l-late', 350), // 250ms > 200ms deadline
        publication(rightAdm, 'r-ok', 280), // 180ms <= 200ms deadline
      ],
      mappings: [
        mapping(leftReceipt, leftCase, 'org/repo', 9),
        mapping(rightReceipt, rightCase, 'org/repo', 9),
      ],
      asOfMs: 400,
      deadlineMs: 200,
      left: selector(leftReceipt),
      right: selector(rightReceipt),
    });

    expect(report.paired).toHaveLength(1);
    expect(report.paired[0]!.left.late).toBe(true);
    expect(report.paired[0]!.right.late).toBe(false);
    expect(report.paired[0]!.leftDurationMs).toBe(250);
    expect(report.paired[0]!.rightDurationMs).toBe(180);
    expect(report.paired[0]!.deltaMs).toBe(-70);
    expect(report.left.evidence.latePullRequests).toBe(1);
    expect(report.right.evidence.latePullRequests).toBe(0);
  });

  it('accounts separately for mismatched heads, missing sides, pending, failed, and missing admissions without substituting asOfMs', () => {
    const leftCases = [
      result('mismatch', 'head-left-only'),
      result('left-only', 'head-lo'),
      result('pending', 'head-pend'),
      result('failed', 'head-fail'),
      result('missing-adm', 'head-miss'),
      result('unmapped', 'head-unmapped'),
    ];
    const rightCases = [
      result('mismatch', 'head-right-only'),
      result('right-only', 'head-ro'),
      result('pending', 'head-pend'),
      result('failed', 'head-fail'),
      result('missing-adm', 'head-miss'),
    ];
    const leftReceipt = receipt(7, leftCases, baseConfig);
    const rightReceipt = receipt(8, rightCases, rightConfig);

    const lMismatch = admission(leftReceipt, leftCases[0]!, 100);
    const lOnly = admission(leftReceipt, leftCases[1]!, 100);
    const lPending = admission(leftReceipt, leftCases[2]!, 100);
    const lFailed = admission(leftReceipt, leftCases[3]!, 100, 180);
    const lUnmapped = admission(leftReceipt, leftCases[5]!, 100);

    const rMismatch = admission(rightReceipt, rightCases[0]!, 100);
    const rOnly = admission(rightReceipt, rightCases[1]!, 100);
    const rPending = admission(rightReceipt, rightCases[2]!, 100);
    const rFailed = admission(rightReceipt, rightCases[3]!, 100);
    const rMissingAdm = admission(rightReceipt, rightCases[4]!, 100);

    const report = pairedReviewLatency({
      receipts: [entry(leftReceipt), entry(rightReceipt)],
      admissions: [
        lMismatch,
        lOnly,
        lPending,
        lFailed,
        lUnmapped,
        rMismatch,
        rOnly,
        rPending,
        rFailed,
        rMissingAdm,
      ],
      publications: [
        publication(lMismatch, 'lm', 150),
        publication(rMismatch, 'rm', 160),
        publication(lOnly, 'lo', 170),
        publication(rOnly, 'ro', 180),
        publication(rPending, 'rp-after-cutoff', 501), // after asOfMs=500 -> pending
        publication(rFailed, 'rf', 190),
        publication(rMissingAdm, 'rma', 210),
        publication(lUnmapped, 'lu', 140),
      ],
      mappings: [
        mapping(leftReceipt, leftCases[0]!, 'org/repo', 1),
        mapping(rightReceipt, rightCases[0]!, 'org/repo', 1),
        mapping(leftReceipt, leftCases[1]!, 'org/repo', 2),
        mapping(rightReceipt, rightCases[1]!, 'org/repo', 3),
        mapping(leftReceipt, leftCases[2]!, 'org/repo', 4),
        mapping(rightReceipt, rightCases[2]!, 'org/repo', 4),
        mapping(leftReceipt, leftCases[3]!, 'org/repo', 5),
        mapping(rightReceipt, rightCases[3]!, 'org/repo', 5),
        mapping(leftReceipt, leftCases[4]!, 'org/repo', 6),
        mapping(rightReceipt, rightCases[4]!, 'org/repo', 6),
      ],
      asOfMs: 500,
      deadlineMs: 200,
      left: selector(leftReceipt),
      right: selector(rightReceipt),
    });

    expect(report.paired).toEqual([]);
    expect(report.counts).toEqual({
      paired: 0,
      mismatchedHeads: 1,
      missingLeft: 1,
      missingRight: 1,
      unobserved: 3,
    });
    expect(report.mismatchedHeads).toEqual([
      {
        repository: 'org/repo',
        pullRequestNumber: 1,
        leftHeadDigest: hash('head-left-only'),
        rightHeadDigest: hash('head-right-only'),
        left: expect.objectContaining({ receiptId: 'lm', durationMs: 50 }),
        right: expect.objectContaining({ receiptId: 'rm', durationMs: 60 }),
      },
    ]);
    expect(report.missingSides.map((s) => [s.pullRequestNumber, s.missingSide])).toEqual([
      [2, 'right'],
      [3, 'left'],
    ]);
    expect(
      report.unobservedPullRequests.map((u) => [u.pullRequestNumber, u.leftStatus, u.rightStatus]),
    ).toEqual([
      [4, 'pending', 'pending'],
      [5, 'failed', 'measured'],
      [6, 'missing_admission', 'measured'],
    ]);
    expect(report.left.evidence.pendingPullRequests).toBe(1);
    expect(report.left.evidence.failedPullRequests).toBe(1);
    expect(report.left.evidence.missingAdmissionPullRequests).toBe(1);
    expect(report.left.evidence.unresolvedMappingCount).toBe(1);
    expect(report.right.evidence.pendingPullRequests).toBe(1);
    expect(report.right.evidence.failedPullRequests).toBe(0);
    expect(report.right.evidence.missingAdmissionPullRequests).toBe(0);
    // Cutoff 500 is never substituted for missing publications.
    expect(report.unobservedPullRequests[0]!.left.earliestVerifiedReview).toBeNull();
    expect(report.unobservedPullRequests[0]!.right.earliestVerifiedReview).toBeNull();
  });

  it('keeps repeated PR numbers across different repositories distinct', () => {
    const leftCases = [result('a-10', 'head-a10'), result('b-10', 'head-b10')];
    const rightCases = [result('a-10', 'head-a10'), result('b-10', 'head-b10')];
    const leftReceipt = receipt(9, leftCases, baseConfig);
    const rightReceipt = receipt(10, rightCases, rightConfig);

    const lA = admission(leftReceipt, leftCases[0]!, 100);
    const lB = admission(leftReceipt, leftCases[1]!, 100);
    const rA = admission(rightReceipt, rightCases[0]!, 100);
    const rB = admission(rightReceipt, rightCases[1]!, 100);

    const report = pairedReviewLatency({
      receipts: [entry(leftReceipt), entry(rightReceipt)],
      admissions: [lA, lB, rA, rB],
      publications: [
        publication(lA, 'la', 140),
        publication(rA, 'ra', 160),
        publication(lB, 'lb', 200),
        publication(rB, 'rb', 150),
      ],
      mappings: [
        mapping(leftReceipt, leftCases[1]!, 'org/beta', 10),
        mapping(leftReceipt, leftCases[0]!, 'Org/Alpha', 10),
        mapping(rightReceipt, rightCases[0]!, 'org/alpha', 10),
        mapping(rightReceipt, rightCases[1]!, 'ORG/BETA', 10),
      ],
      asOfMs: 500,
      deadlineMs: 200,
      left: selector(leftReceipt),
      right: selector(rightReceipt),
    });

    expect(report.paired.map((p) => [p.repository, p.pullRequestNumber, p.deltaMs])).toEqual([
      ['org/alpha', 10, 20],
      ['org/beta', 10, -50],
    ]);
  });

  it('handles empty overlap without inventing durations', () => {
    const leftCase = result('l-1', 'head-1');
    const rightCase = result('r-2', 'head-2');
    const leftReceipt = receipt(11, [leftCase], baseConfig);
    const rightReceipt = receipt(12, [rightCase], rightConfig);
    const lAdm = admission(leftReceipt, leftCase, 100);
    const rAdm = admission(rightReceipt, rightCase, 100);

    const report = pairedReviewLatency({
      receipts: [entry(leftReceipt), entry(rightReceipt)],
      admissions: [lAdm, rAdm],
      publications: [publication(lAdm, 'pl', 150), publication(rAdm, 'pr', 190)],
      mappings: [
        mapping(leftReceipt, leftCase, 'org/alpha', 1),
        mapping(rightReceipt, rightCase, 'org/beta', 2),
      ],
      asOfMs: 500,
      deadlineMs: 200,
      left: selector(leftReceipt),
      right: selector(rightReceipt),
    });

    expect(report.paired).toEqual([]);
    expect(report.counts).toEqual({
      paired: 0,
      mismatchedHeads: 0,
      missingLeft: 1,
      missingRight: 1,
      unobserved: 0,
    });
  });

  it('rejects malformed selectors, identical groups, cross-corpus comparisons, and missing groups', () => {
    const leftCase = result('c-1', 'head-1');
    const rightCase = result('c-1', 'head-1');
    const leftReceipt = receipt(13, [leftCase], baseConfig, 'corpus-a');
    const rightReceipt = receipt(14, [rightCase], rightConfig, 'corpus-b');
    const lAdm = admission(leftReceipt, leftCase, 100);
    const rAdm = admission(rightReceipt, rightCase, 100);

    const base = {
      receipts: [entry(leftReceipt), entry(rightReceipt)],
      admissions: [lAdm, rAdm],
      publications: [publication(lAdm, 'pl', 150), publication(rAdm, 'pr', 160)],
      mappings: [
        mapping(leftReceipt, leftCase, 'org/repo', 1),
        mapping(rightReceipt, rightCase, 'org/repo', 1),
      ],
      asOfMs: 500,
      deadlineMs: 200,
    };

    expect(() =>
      pairedReviewLatency({ ...base, left: selector(leftReceipt), right: selector(leftReceipt) }),
    ).toThrow();
    expect(() =>
      pairedReviewLatency({ ...base, left: selector(leftReceipt), right: selector(rightReceipt) }),
    ).toThrow();
    expect(() =>
      pairedReviewLatency({
        ...base,
        left: selector(leftReceipt),
        right: { corpusDigest: leftReceipt.corpusDigest, configuration: rightConfig },
      }),
    ).toThrow();
    expect(() =>
      pairedReviewLatency({
        ...base,
        left: new Proxy(selector(leftReceipt), {}),
        right: { corpusDigest: leftReceipt.corpusDigest, configuration: rightConfig },
      }),
    ).toThrow();
  });
});
