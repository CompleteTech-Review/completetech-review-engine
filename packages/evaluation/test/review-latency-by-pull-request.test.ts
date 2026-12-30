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

const hash = (s: string) => evaluationDocumentDigest(s);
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
  elapsedMs: 99999,
  inputTokens: 0,
  outputTokens: 0,
});

function receipt(id: number, results: EvaluationCaseResult[], c = config): EvaluationReceipt {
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
    evidenceDigest: evaluationDocumentDigest({
      outcome,
      results: [...results].sort((a, b) => a.caseId.localeCompare(b.caseId)),
    }),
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
  preset: (r.configuration as typeof config).preset,
});

describe('review latency by pull request', () => {
  it('aggregates multiple cases on one PR using the earliest eligible verified review and its own head start', () => {
    const r = receipt(1, [result('head-a', 'head-a'), result('head-b', 'head-b')]);
    const [caseA, caseB] = r.results;
    const admA = admission(r, caseA!, 100);
    const admB = admission(r, caseB!, 140);

    const report = reviewLatencyByPullRequest({
      receipts: [entry(r)],
      admissions: [admA, admB],
      publications: [publication(admA, 'pub-a', 260), publication(admB, 'pub-b', 200)],
      mappings: [mapping(r, caseA!, 'org/repo', 42), mapping(r, caseB!, 'org/repo', 42)],
      asOfMs: 500,
      deadlineMs: 100,
    });

    const group = report.groups[0]!;
    expect(group.firstReview).toEqual({
      sampleCount: 2,
      pending: 0,
      failed: 0,
      late: 1,
      durationsMs: [60, 160],
    });
    expect(group.timeToFirstReview).toBeNull();
    expect(group.timeToFirstReviewStatus).toBe('not_measured');
    expect(group.unresolvedMappingCount).toBe(0);
    expect(group.pullRequestLatency).toEqual([
      {
        repository: 'org/repo',
        pullRequestNumber: 42,
        caseCount: 2,
        observedCases: 2,
        pending: 0,
        failed: 0,
        late: 1,
        missingAdmissionCount: 0,
        earliestVerifiedReview: {
          runId: r.runId,
          caseId: 'head-b',
          headDigest: caseB!.headDigest,
          receiptId: 'pub-b',
          admittedAtMs: 140,
          publishedAtMs: 200,
          durationMs: 60,
          late: false,
        },
      },
    ]);
  });

  it('deduplicates publication retries and keeps the earliest verified receipt', () => {
    const r = receipt(2, [result('case-1', 'head-1')]);
    const item = r.results[0]!;
    const adm = admission(r, item, 100);
    const retry = publication(adm, 'retry-late', 320);

    const report = reviewLatencyByPullRequest({
      receipts: [entry(r)],
      admissions: [adm],
      publications: [retry, retry, publication(adm, 'first-ok', 175)],
      mappings: [mapping(r, item, 'org/repo', 7)],
      asOfMs: 500,
      deadlineMs: 100,
    });

    expect(report.groups[0]!.pullRequestLatency).toEqual([
      {
        repository: 'org/repo',
        pullRequestNumber: 7,
        caseCount: 1,
        observedCases: 1,
        pending: 0,
        failed: 0,
        late: 0,
        missingAdmissionCount: 0,
        earliestVerifiedReview: {
          runId: r.runId,
          caseId: 'case-1',
          headDigest: item.headDigest,
          receiptId: 'first-ok',
          admittedAtMs: 100,
          publishedAtMs: 175,
          durationMs: 75,
          late: false,
        },
      },
    ]);
  });

  it('separates two repositories that share the same PR number', () => {
    const r = receipt(3, [result('repo-a-case', 'head-a'), result('repo-b-case', 'head-b')]);
    const [caseA, caseB] = r.results;
    const admA = admission(r, caseA!, 100);
    const admB = admission(r, caseB!, 100);

    const report = reviewLatencyByPullRequest({
      receipts: [entry(r)],
      admissions: [admA, admB],
      publications: [publication(admA, 'pub-a', 150), publication(admB, 'pub-b', 250)],
      mappings: [mapping(r, caseB!, 'org/beta', 10), mapping(r, caseA!, 'org/alpha', 10)],
      asOfMs: 500,
      deadlineMs: 100,
    });

    expect(report.groups[0]!.pullRequestLatency).toEqual([
      {
        repository: 'org/alpha',
        pullRequestNumber: 10,
        caseCount: 1,
        observedCases: 1,
        pending: 0,
        failed: 0,
        late: 0,
        missingAdmissionCount: 0,
        earliestVerifiedReview: {
          runId: r.runId,
          caseId: 'repo-a-case',
          headDigest: caseA!.headDigest,
          receiptId: 'pub-a',
          admittedAtMs: 100,
          publishedAtMs: 150,
          durationMs: 50,
          late: false,
        },
      },
      {
        repository: 'org/beta',
        pullRequestNumber: 10,
        caseCount: 1,
        observedCases: 1,
        pending: 0,
        failed: 0,
        late: 1,
        missingAdmissionCount: 0,
        earliestVerifiedReview: {
          runId: r.runId,
          caseId: 'repo-b-case',
          headDigest: caseB!.headDigest,
          receiptId: 'pub-b',
          admittedAtMs: 100,
          publishedAtMs: 250,
          durationMs: 150,
          late: true,
        },
      },
    ]);
  });

  it('tracks a failed case and a publication after the cutoff without inventing durations', () => {
    const r = receipt(4, [result('failed-case', 'head-f'), result('late-cutoff-case', 'head-l')]);
    const [failedCase, afterCutoffCase] = r.results;
    const failedAdm = admission(r, failedCase!, 100, 180);
    const afterCutoffAdm = admission(r, afterCutoffCase!, 120, null);

    const report = reviewLatencyByPullRequest({
      receipts: [entry(r)],
      admissions: [failedAdm, afterCutoffAdm],
      publications: [publication(afterCutoffAdm, 'after-cutoff', 600)],
      mappings: [
        mapping(r, failedCase!, 'org/repo', 99),
        mapping(r, afterCutoffCase!, 'org/repo', 100),
      ],
      asOfMs: 500,
      deadlineMs: 100,
    });

    expect(report.groups[0]!.pullRequestLatency).toEqual([
      {
        repository: 'org/repo',
        pullRequestNumber: 99,
        caseCount: 1,
        observedCases: 0,
        pending: 0,
        failed: 1,
        late: 1,
        missingAdmissionCount: 0,
        earliestVerifiedReview: null,
      },
      {
        repository: 'org/repo',
        pullRequestNumber: 100,
        caseCount: 1,
        observedCases: 0,
        pending: 1,
        failed: 0,
        late: 1,
        missingAdmissionCount: 0,
        earliestVerifiedReview: null,
      },
    ]);
  });

  it('does not pair an earlier failed head start with a later head publication on the same PR', () => {
    const r = receipt(5, [result('old-head', 'head-old'), result('new-head', 'head-new')]);
    const [oldHead, newHead] = r.results;
    const oldAdm = admission(r, oldHead!, 50, 90);
    const newAdm = admission(r, newHead!, 150, null);

    const report = reviewLatencyByPullRequest({
      receipts: [entry(r)],
      admissions: [oldAdm, newAdm],
      publications: [publication(newAdm, 'new-pub', 210)],
      mappings: [mapping(r, oldHead!, 'org/repo', 55), mapping(r, newHead!, 'org/repo', 55)],
      asOfMs: 500,
      deadlineMs: 100,
    });

    expect(report.groups[0]!.pullRequestLatency).toEqual([
      {
        repository: 'org/repo',
        pullRequestNumber: 55,
        caseCount: 2,
        observedCases: 1,
        pending: 0,
        failed: 1,
        late: 1,
        missingAdmissionCount: 0,
        earliestVerifiedReview: {
          runId: r.runId,
          caseId: 'new-head',
          headDigest: newHead!.headDigest,
          receiptId: 'new-pub',
          admittedAtMs: 150,
          publishedAtMs: 210,
          durationMs: 60,
          late: false,
        },
      },
    ]);
  });

  it('retains unresolved mappings and mapped cases missing admissions', () => {
    const r = receipt(6, [result('unmapped'), result('mapped-no-adm')]);
    const [unmapped, mappedNoAdm] = r.results;
    const unmappedAdm = admission(r, unmapped!, 100);

    const report = reviewLatencyByPullRequest({
      receipts: [entry(r)],
      admissions: [unmappedAdm],
      publications: [publication(unmappedAdm, 'pub-u', 140)],
      mappings: [mapping(r, mappedNoAdm!, 'org/repo', 12)],
      asOfMs: 500,
      deadlineMs: 100,
    });

    const group = report.groups[0]!;
    expect(group.missingAdmissionCount).toBe(1);
    expect(group.unresolvedMappingCount).toBe(1);
    expect(group.unresolvedMappings).toEqual([
      {
        runId: r.runId,
        caseId: 'unmapped',
        headDigest: unmapped!.headDigest,
      },
    ]);
    expect(group.pullRequestLatency).toEqual([
      {
        repository: 'org/repo',
        pullRequestNumber: 12,
        caseCount: 0,
        observedCases: 0,
        pending: 0,
        failed: 0,
        late: 0,
        missingAdmissionCount: 1,
        earliestVerifiedReview: null,
      },
    ]);
  });

  it('separates PR breakdowns across pinned preset configurations', () => {
    const presetB = { ...config, preset: 'preset-b' };
    const a = receipt(7, [result('shared')], config);
    const b = receipt(8, [result('shared')], presetB);
    const admA = admission(a, a.results[0]!, 100);
    const admB = admission(b, b.results[0]!, 100);

    const report = reviewLatencyByPullRequest({
      receipts: [entry(a), entry(b)],
      admissions: [admA, admB],
      publications: [publication(admA, 'pub-a', 150), publication(admB, 'pub-b', 220)],
      mappings: [
        mapping(a, a.results[0]!, 'org/repo', 3),
        mapping(b, b.results[0]!, 'org/repo', 3),
      ],
      asOfMs: 500,
      deadlineMs: 100,
    });

    const groupA = report.groups.find((g) => g.configuration.preset === 'preset-a')!;
    const groupB = report.groups.find((g) => g.configuration.preset === 'preset-b')!;
    expect(groupA.pullRequestLatency[0]?.earliestVerifiedReview?.durationMs).toBe(50);
    expect(groupB.pullRequestLatency[0]?.earliestVerifiedReview?.durationMs).toBe(120);
  });

  it('rejects duplicate, unknown, padded-repository, and preset-mismatched mappings', () => {
    const r = receipt(9, [result('case-1')]);
    const item = r.results[0]!;
    const adm = admission(r, item, 100);
    const valid = mapping(r, item, 'org/repo', 1);
    const base = {
      receipts: [entry(r)],
      admissions: [adm],
      publications: [],
      asOfMs: 500,
      deadlineMs: 100,
    };

    expect(() => reviewLatencyByPullRequest({ ...base, mappings: [valid, valid] })).toThrow(
      'Invalid evaluation case pull-request mapping',
    );
    expect(() =>
      reviewLatencyByPullRequest({
        ...base,
        mappings: [{ ...valid, caseId: 'missing' }],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');
    expect(() =>
      reviewLatencyByPullRequest({
        ...base,
        mappings: [{ ...valid, repository: ' org/repo ' }],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');
    expect(() =>
      reviewLatencyByPullRequest({
        ...base,
        mappings: [{ ...valid, preset: 'other-preset' }],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');
    expect(() =>
      reviewLatencyByPullRequest({
        ...base,
        mappings: [{ ...valid, pullRequestNumber: 0 }],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');
  });

  it('rejects proxied or malformed mapping containers via canonical validation', () => {
    const r = receipt(10, [result('case-1')]);
    const item = r.results[0]!;
    const adm = admission(r, item, 100);
    const valid = mapping(r, item, 'org/repo', 1);
    const base = {
      receipts: [entry(r)],
      admissions: [adm],
      publications: [],
      asOfMs: 500,
      deadlineMs: 100,
    };

    expect(() => reviewLatencyByPullRequest({ ...base, mappings: new Proxy([valid], {}) })).toThrow(
      'Invalid review latency by pull-request input',
    );
    expect(() => reviewLatencyByPullRequest({ ...base, mappings: [new Proxy(valid, {})] })).toThrow(
      'Evaluation store invalid_input',
    );
  });
});
