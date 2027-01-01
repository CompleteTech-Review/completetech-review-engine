import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationReceipt,
} from '@ctr/db';
import type { EvaluationCasePullRequestMapping } from '../src/baseline-cost-evidence.js';
import type { GroupedReceiptInput } from '../src/grouped-receipt-report.js';
import { presetHeadLatency } from '../src/preset-head-latency.js';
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

describe('preset head latency', () => {
  it('retains both heads when an older head publishes last while preserving PR-level earliest review', () => {
    const r = receipt(1, [result('push-1', 'head-old'), result('push-2', 'head-new')]);
    const [oldCase, newCase] = r.results;
    const oldAdm = admission(r, oldCase!, 100);
    const newAdm = admission(r, newCase!, 200);
    const input = {
      receipts: [entry(r)],
      admissions: [oldAdm, newAdm],
      publications: [publication(oldAdm, 'pub-old', 350), publication(newAdm, 'pub-new', 260)],
      mappings: [mapping(r, oldCase!, 'org/repo', 42), mapping(r, newCase!, 'org/repo', 42)],
      asOfMs: 500,
      deadlineMs: 100,
    };

    const base = reviewLatencyByPullRequest(input);
    const report = presetHeadLatency(input);

    expect(report.groups[0]!.firstReview).toEqual(base.groups[0]!.firstReview);
    expect(report.groups[0]!.timeToFirstReview).toBeNull();
    expect(report.groups[0]!.timeToFirstReviewStatus).toBe('not_measured');
    expect(report.groups[0]!.pullRequestLatency[0]!.earliestVerifiedReview).toEqual(
      base.groups[0]!.pullRequestLatency[0]!.earliestVerifiedReview,
    );
    expect(report.groups[0]!.pullRequestLatency[0]!.earliestVerifiedReview?.caseId).toBe('push-2');

    const heads = report.groups[0]!.pullRequestLatency[0]!.headLatency;
    const expectedOld = {
      headDigest: oldCase!.headDigest,
      caseCount: 1,
      observedCases: 1,
      pending: 0,
      failed: 0,
      late: 1,
      missingAdmissionCount: 0,
      earliestVerifiedReview: {
        runId: r.runId,
        caseId: 'push-1',
        headDigest: oldCase!.headDigest,
        receiptId: 'pub-old',
        admittedAtMs: 100,
        publishedAtMs: 350,
        durationMs: 250,
        late: true,
      },
    };
    const expectedNew = {
      headDigest: newCase!.headDigest,
      caseCount: 1,
      observedCases: 1,
      pending: 0,
      failed: 0,
      late: 0,
      missingAdmissionCount: 0,
      earliestVerifiedReview: {
        runId: r.runId,
        caseId: 'push-2',
        headDigest: newCase!.headDigest,
        receiptId: 'pub-new',
        admittedAtMs: 200,
        publishedAtMs: 260,
        durationMs: 60,
        late: false,
      },
    };
    expect(heads).toEqual(
      [expectedOld, expectedNew].sort((a, b) =>
        a.headDigest < b.headDigest ? -1 : a.headDigest > b.headDigest ? 1 : 0,
      ),
    );
  });

  it('tracks a pending newer head alongside an observed older head without inventing durations', () => {
    const r = receipt(2, [result('push-1', 'head-1'), result('push-2', 'head-2')]);
    const [head1, head2] = r.results;
    const adm1 = admission(r, head1!, 100);
    const adm2 = admission(r, head2!, 450);

    const report = presetHeadLatency({
      receipts: [entry(r)],
      admissions: [adm1, adm2],
      publications: [publication(adm1, 'pub-1', 180), publication(adm2, 'after-cutoff', 600)],
      mappings: [mapping(r, head1!, 'org/repo', 15), mapping(r, head2!, 'org/repo', 15)],
      asOfMs: 500,
      deadlineMs: 100,
    });

    const pr = report.groups[0]!.pullRequestLatency[0]!;
    expect(pr.earliestVerifiedReview?.headDigest).toBe(head1!.headDigest);
    expect(pr.pending).toBe(1);
    expect(pr.observedCases).toBe(1);
    const h1 = pr.headLatency.find((h) => h.headDigest === head1!.headDigest)!;
    const h2 = pr.headLatency.find((h) => h.headDigest === head2!.headDigest)!;
    expect(h1).toEqual({
      headDigest: head1!.headDigest,
      caseCount: 1,
      observedCases: 1,
      pending: 0,
      failed: 0,
      late: 0,
      missingAdmissionCount: 0,
      earliestVerifiedReview: {
        runId: r.runId,
        caseId: 'push-1',
        headDigest: head1!.headDigest,
        receiptId: 'pub-1',
        admittedAtMs: 100,
        publishedAtMs: 180,
        durationMs: 80,
        late: false,
      },
    });
    expect(h2).toEqual({
      headDigest: head2!.headDigest,
      caseCount: 1,
      observedCases: 0,
      pending: 1,
      failed: 0,
      late: 0,
      missingAdmissionCount: 0,
      earliestVerifiedReview: null,
    });
  });

  it('groups several cases on the same head and retains its earliest eligible publication', () => {
    const r = receipt(3, [
      result('case-a', 'shared-head'),
      result('case-b', 'shared-head'),
      result('case-c', 'shared-head'),
    ]);
    const [caseA, caseB, caseC] = r.results;
    const admA = admission(r, caseA!, 100);
    const admB = admission(r, caseB!, 120);
    const admC = admission(r, caseC!, 140, 200);

    const report = presetHeadLatency({
      receipts: [entry(r)],
      admissions: [admA, admB, admC],
      publications: [publication(admA, 'pub-a', 260), publication(admB, 'pub-b', 190)],
      mappings: [
        mapping(r, caseA!, 'org/repo', 8),
        mapping(r, caseB!, 'org/repo', 8),
        mapping(r, caseC!, 'org/repo', 8),
      ],
      asOfMs: 500,
      deadlineMs: 100,
    });

    const pr = report.groups[0]!.pullRequestLatency[0]!;
    expect(pr.headLatency).toEqual([
      {
        headDigest: caseA!.headDigest,
        caseCount: 3,
        observedCases: 2,
        pending: 0,
        failed: 1,
        late: 2,
        missingAdmissionCount: 0,
        earliestVerifiedReview: {
          runId: r.runId,
          caseId: 'case-b',
          headDigest: caseB!.headDigest,
          receiptId: 'pub-b',
          admittedAtMs: 120,
          publishedAtMs: 190,
          durationMs: 70,
          late: false,
        },
      },
    ]);
  });

  it('deduplicates repeated receipts and keeps the earliest eligible receipt per head', () => {
    const r = receipt(4, [result('case-1', 'head-1')]);
    const item = r.results[0]!;
    const adm = admission(r, item, 100);
    const first = publication(adm, 'pub-first', 175);
    const retry = publication(adm, 'pub-retry', 290);

    const report = presetHeadLatency({
      receipts: [entry(r), entry(r)],
      admissions: [adm],
      publications: [retry, retry, first, first],
      mappings: [mapping(r, item, 'org/repo', 9)],
      asOfMs: 500,
      deadlineMs: 100,
    });

    expect(report.groups[0]!.pullRequestLatency[0]!.headLatency).toEqual([
      {
        headDigest: item.headDigest,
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
          receiptId: 'pub-first',
          admittedAtMs: 100,
          publishedAtMs: 175,
          durationMs: 75,
          late: false,
        },
      },
    ]);
  });

  it('retains unresolved mappings and mapped completed cases missing admissions by head', () => {
    const r = receipt(5, [result('unmapped', 'head-u'), result('no-adm', 'head-m')]);
    const [unmapped, noAdm] = r.results;
    const unmappedAdm = admission(r, unmapped!, 100);

    const report = presetHeadLatency({
      receipts: [entry(r)],
      admissions: [unmappedAdm],
      publications: [publication(unmappedAdm, 'pub-u', 150)],
      mappings: [mapping(r, noAdm!, 'org/repo', 12)],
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
    expect(group.pullRequestLatency[0]!.headLatency).toEqual([
      {
        headDigest: noAdm!.headDigest,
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

  it('produces identical output regardless of input ordering', () => {
    const presetB = { ...config, preset: 'preset-b' };
    const rA = receipt(6, [result('a-1', 'head-x'), result('a-2', 'head-y')], config);
    const rB = receipt(7, [result('b-1', 'head-z')], presetB);
    const admA1 = admission(rA, rA.results[0]!, 100);
    const admA2 = admission(rA, rA.results[1]!, 110);
    const admB1 = admission(rB, rB.results[0]!, 100);
    const pubA1 = publication(admA1, 'pub-a1', 150);
    const pubA2 = publication(admA2, 'pub-a2', 150);
    const pubB1 = publication(admB1, 'pub-b1', 250);
    const mapA1 = mapping(rA, rA.results[0]!, 'org/repo', 3);
    const mapA2 = mapping(rA, rA.results[1]!, 'org/repo', 3);
    const mapB1 = mapping(rB, rB.results[0]!, 'org/repo', 3);

    const forward = presetHeadLatency({
      receipts: [entry(rA), entry(rB)],
      admissions: [admA1, admA2, admB1],
      publications: [pubA1, pubA2, pubB1],
      mappings: [mapA1, mapA2, mapB1],
      asOfMs: 500,
      deadlineMs: 100,
    });

    const reversed = presetHeadLatency({
      receipts: [entry(rB), entry(rA)],
      admissions: [admB1, admA2, admA1],
      publications: [pubB1, pubA2, pubA1],
      mappings: [mapB1, mapA2, mapA1],
      asOfMs: 500,
      deadlineMs: 100,
    });

    expect(reversed).toEqual(forward);
  });

  it('separates head breakdowns by corpus, configuration, repository, and PR number', () => {
    const presetB = { ...config, preset: 'preset-b' };
    const rA = receipt(8, [result('c-1', 'same-head'), result('c-2', 'same-head')], config);
    const rB = receipt(9, [result('c-1', 'same-head')], presetB);
    const admA1 = admission(rA, rA.results[0]!, 100);
    const admA2 = admission(rA, rA.results[1]!, 100);
    const admB1 = admission(rB, rB.results[0]!, 100);

    const report = presetHeadLatency({
      receipts: [entry(rA), entry(rB)],
      admissions: [admA1, admA2, admB1],
      publications: [
        publication(admA1, 'pub-a1', 140),
        publication(admA2, 'pub-a2', 190),
        publication(admB1, 'pub-b1', 260),
      ],
      mappings: [
        mapping(rA, rA.results[0]!, 'org/alpha', 5),
        mapping(rA, rA.results[1]!, 'org/beta', 5),
        mapping(rB, rB.results[0]!, 'org/alpha', 5),
      ],
      asOfMs: 500,
      deadlineMs: 100,
    });

    const groupA = report.groups.find((g) => g.configuration.preset === 'preset-a')!;
    const groupB = report.groups.find((g) => g.configuration.preset === 'preset-b')!;
    expect(groupA.pullRequestLatency).toHaveLength(2);
    expect(groupA.pullRequestLatency[0]!.headLatency[0]!.earliestVerifiedReview?.durationMs).toBe(
      40,
    );
    expect(groupA.pullRequestLatency[1]!.headLatency[0]!.earliestVerifiedReview?.durationMs).toBe(
      90,
    );
    expect(groupB.pullRequestLatency[0]!.headLatency[0]!.earliestVerifiedReview?.durationMs).toBe(
      160,
    );
    expect(groupB.pullRequestLatency[0]!.headLatency[0]!.late).toBe(1);
  });

  it('reuses reviewLatencyByPullRequest validation and rejects malformed inputs', () => {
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

    expect(() => presetHeadLatency({ ...base, mappings: [valid, valid] })).toThrow(
      'Invalid evaluation case pull-request mapping',
    );
    expect(() =>
      presetHeadLatency({ ...base, mappings: [{ ...valid, repository: ' org/repo ' }] }),
    ).toThrow('Invalid evaluation case pull-request mapping');
    expect(() => presetHeadLatency({ ...base, mappings: new Proxy([valid], {}) })).toThrow(
      'Invalid review latency by pull-request input',
    );
  });
});
