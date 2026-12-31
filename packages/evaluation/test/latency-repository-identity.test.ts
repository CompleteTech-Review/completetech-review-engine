import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationReceipt,
} from '@ctr/db';
import type { EvaluationCasePullRequestMapping } from '../src/baseline-cost-evidence.js';
import type { GroupedReceiptInput } from '../src/grouped-receipt-report.js';
import { reviewLatencyByPullRequest } from '../src/review-latency-by-pull-request.js';
import { aggregateEvaluationScores } from '../src/scoring.js';

const hash = (value: string) => evaluationDocumentDigest(value);
const config = {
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
  elapsedMs: 1,
  inputTokens: 0,
  outputTokens: 0,
});

function receipt(id: number, item: EvaluationCaseResult, c = config): EvaluationReceipt {
  const results = [item];
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(results) };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash('corpus'),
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
    evidenceDigest: evaluationDocumentDigest({ outcome, results }),
    replayed: false,
  };
}

const entry = (r: EvaluationReceipt): GroupedReceiptInput => ({
  receipt: r,
  configuration: r.configuration as typeof config,
});

const admission = (
  r: EvaluationReceipt,
  item: EvaluationCaseResult,
  admittedAtMs: number,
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
  pullRequestNumber = 42,
): EvaluationCasePullRequestMapping => ({
  evaluationRunId: r.runId,
  caseId: item.caseId,
  repository,
  pullRequestNumber,
  preset: (r.configuration as typeof config).preset,
});

describe('review latency repository identity', () => {
  it('regroups mixed-case mappings across runs and heads deterministically with each head admission', () => {
    const verifiedA = receipt(1, result('verified-a', 'head-a'));
    const verifiedB = receipt(2, result('verified-b', 'head-b'));
    const pendingRun = receipt(3, result('pending'));
    const failedRun = receipt(4, result('failed'));
    const missingRun = receipt(5, result('missing'));
    const a = admission(verifiedA, verifiedA.results[0]!, 100);
    const b = admission(verifiedB, verifiedB.results[0]!, 180);
    const pending = admission(pendingRun, pendingRun.results[0]!, 190);
    const failed = admission(failedRun, failedRun.results[0]!, 120, 200);
    const entries = [verifiedA, verifiedB, pendingRun, failedRun, missingRun].map(entry);
    const admissions = [a, b, pending, failed];
    const publications = [publication(a, 'pub-a', 250), publication(b, 'pub-b', 220)];
    const mappings = [
      mapping(verifiedA, verifiedA.results[0]!, 'Org/Repo'),
      mapping(verifiedB, verifiedB.results[0]!, 'org/repo'),
      mapping(pendingRun, pendingRun.results[0]!, 'ORG/REPO'),
      mapping(failedRun, failedRun.results[0]!, 'Org/Repo'),
      mapping(missingRun, missingRun.results[0]!, 'org/REPO'),
    ];
    const report = reviewLatencyByPullRequest({
      receipts: entries,
      admissions,
      publications,
      mappings,
      asOfMs: 500,
      deadlineMs: 100,
    });
    const reordered = reviewLatencyByPullRequest({
      receipts: [...entries].reverse(),
      admissions: [...admissions].reverse(),
      publications: [...publications].reverse(),
      mappings: [...mappings].reverse(),
      asOfMs: 500,
      deadlineMs: 100,
    });

    expect(report.groups[0]!.pullRequestLatency).toEqual([
      {
        repository: 'org/repo',
        pullRequestNumber: 42,
        caseCount: 4,
        observedCases: 2,
        pending: 1,
        failed: 1,
        late: 3,
        missingAdmissionCount: 1,
        earliestVerifiedReview: {
          runId: verifiedB.runId,
          caseId: 'verified-b',
          headDigest: verifiedB.results[0]!.headDigest,
          receiptId: 'pub-b',
          admittedAtMs: 180,
          publishedAtMs: 220,
          durationMs: 40,
          late: false,
        },
      },
    ]);
    expect(reordered.groups[0]!.pullRequestLatency).toEqual(report.groups[0]!.pullRequestLatency);
    expect(reordered.groups[0]!.firstReview).toEqual(report.groups[0]!.firstReview);
  });

  it('keeps same PR numbers separate across repositories and pinned configurations', () => {
    const alpha = receipt(6, result('alpha'));
    const beta = receipt(7, result('beta'));
    const otherConfig = { ...config, preset: 'preset-b' };
    const configured = receipt(8, result('configured'), otherConfig);
    const report = reviewLatencyByPullRequest({
      receipts: [entry(alpha), entry(beta), entry(configured)],
      admissions: [],
      publications: [],
      mappings: [
        mapping(alpha, alpha.results[0]!, 'Org/Alpha'),
        mapping(beta, beta.results[0]!, 'org/beta'),
        mapping(configured, configured.results[0]!, 'ORG/ALPHA'),
      ],
      asOfMs: 500,
      deadlineMs: 100,
    });

    const presetA = report.groups.find((group) => group.configuration.preset === 'preset-a')!;
    const presetB = report.groups.find((group) => group.configuration.preset === 'preset-b')!;
    expect(presetA.pullRequestLatency.map((bucket) => bucket.repository)).toEqual([
      'org/alpha',
      'org/beta',
    ]);
    expect(presetB.pullRequestLatency.map((bucket) => bucket.repository)).toEqual(['org/alpha']);
    expect(presetA.pullRequestLatency.every((bucket) => bucket.missingAdmissionCount === 1)).toBe(
      true,
    );
  });

  it('continues to reject padded repository names', () => {
    const r = receipt(9, result('case'));
    expect(() =>
      reviewLatencyByPullRequest({
        receipts: [entry(r)],
        admissions: [],
        publications: [],
        mappings: [mapping(r, r.results[0]!, ' org/repo ')],
        asOfMs: 500,
        deadlineMs: 100,
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');
  });
});
