import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationReceipt,
} from '@ctr/db';
import type { EvaluationCasePullRequestMapping } from '../src/baseline-cost-evidence.js';
import {
  firstReviewPresetEvidence,
  type SyntheticReviewAdmission,
  type VerifiedReviewPublication,
} from '../src/first-review-preset-evidence.js';
import type { GroupedReceiptInput } from '../src/grouped-receipt-report.js';
import { reviewLatencyByPullRequest } from '../src/review-latency-by-pull-request.js';
import type { PullRequestEarliestVerifiedReview } from '../src/review-latency-by-pull-request.js';
import { aggregateEvaluationScores } from '../src/scoring.js';

const hash = (value: string) => evaluationDocumentDigest(value);
const config = (preset: string) => ({
  mode: 'recorded-reference-v1' as const,
  agent: 'reviewer',
  agentVersion: '1',
  preset,
  presetVersion: '1',
  model: 'model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
});

const result = (caseId: string, head: string): EvaluationCaseResult => ({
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

function receipt(id: number, preset: string, rows: EvaluationCaseResult[]): EvaluationReceipt {
  const configuration = config(preset);
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(rows) };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash('corpus'),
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
    results: rows,
    evidenceDigest: evaluationDocumentDigest({
      outcome,
      results: [...rows].sort((a, b) => a.caseId.localeCompare(b.caseId)),
    }),
    replayed: false,
  };
}

const entry = (r: EvaluationReceipt): GroupedReceiptInput => ({
  receipt: r,
  configuration: r.configuration as ReturnType<typeof config>,
});

const admission = (
  r: EvaluationReceipt,
  row: EvaluationCaseResult,
  admittedAtMs: number,
): SyntheticReviewAdmission => ({
  runId: r.runId,
  caseId: row.caseId,
  corpusDigest: r.corpusDigest,
  configurationDigest: r.configurationDigest,
  headDigest: row.headDigest,
  admittedAtMs,
  failedAtMs: null,
});

const publication = (
  a: SyntheticReviewAdmission,
  receiptId: string,
  publishedAtMs: number,
): VerifiedReviewPublication => ({
  runId: a.runId,
  caseId: a.caseId,
  corpusDigest: a.corpusDigest,
  configurationDigest: a.configurationDigest,
  headDigest: a.headDigest,
  receiptId,
  publishedAtMs,
  verified: true,
});

const mapping = (
  r: EvaluationReceipt,
  row: EvaluationCaseResult,
): EvaluationCasePullRequestMapping => ({
  evaluationRunId: r.runId,
  caseId: row.caseId,
  repository: 'org/repo',
  pullRequestNumber: 42,
  preset: r.configuration.preset,
});

function permute<T>(rows: readonly T[], offset: number): T[] {
  const rotated = [...rows.slice(offset % rows.length), ...rows.slice(0, offset % rows.length)];
  return offset % 2 === 0 ? rotated.reverse() : rotated;
}

const byString = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const candidateOrder = (
  a: PullRequestEarliestVerifiedReview,
  b: PullRequestEarliestVerifiedReview,
) =>
  a.publishedAtMs - b.publishedAtMs ||
  a.admittedAtMs - b.admittedAtMs ||
  byString(a.runId, b.runId) ||
  byString(a.caseId, b.caseId) ||
  byString(a.headDigest, b.headDigest) ||
  byString(a.receiptId, b.receiptId);

describe('simultaneous first-review publications by pull request', () => {
  it('selects stable winners across independent input permutations and cutoff ties', () => {
    const a1row = result('alpha', 'head-alpha');
    const a2row = result('beta', 'head-beta');
    const a3row = result('unmapped', 'head-unmapped');
    const b1row = result('gamma', 'head-gamma');
    const a1 = receipt(1, 'preset-a', [a1row]);
    const a2 = receipt(2, 'preset-a', [a2row]);
    const a3 = receipt(3, 'preset-a', [a3row]);
    const b1 = receipt(4, 'preset-b', [b1row]);
    const rows = [
      { receipt: a1, result: a1row, admittedAtMs: 100, mapped: true },
      { receipt: a2, result: a2row, admittedAtMs: 120, mapped: true },
      { receipt: a3, result: a3row, admittedAtMs: 130, mapped: false },
      { receipt: b1, result: b1row, admittedAtMs: 140, mapped: true },
    ];
    const admissions = rows.map((row) => admission(row.receipt, row.result, row.admittedAtMs));
    const mapped = rows.filter((row) => row.mapped);
    const mappings = mapped.map((row) => mapping(row.receipt, row.result));
    const receipts = rows.map((row) => entry(row.receipt));

    // The first two bindings reach PR 42 simultaneously. The documented tie order
    // chooses alpha by admission time; each binding has multiple publication IDs.
    const publications = [
      publication(admissions[0]!, 'z-retry', 200),
      publication(admissions[0]!, 'a-retry', 200),
      publication(admissions[0]!, 'a-retry', 200),
      publication(admissions[1]!, 'beta-pub', 200),
      publication(admissions[1]!, 'beta-at-cutoff', 200),
      publication(admissions[2]!, 'unmapped-pub', 210),
      publication(admissions[3]!, 'gamma-at-cutoff', 200),
      publication(admissions[3]!, 'gamma-after-cutoff', 201),
    ];

    const eligibleRows = [
      { row: rows[0]!, receiptId: 'a-retry', publishedAtMs: 200 },
      { row: rows[1]!, receiptId: 'beta-at-cutoff', publishedAtMs: 200 },
      { row: rows[3]!, receiptId: 'gamma-at-cutoff', publishedAtMs: 200 },
    ];
    const expectedByPreset = new Map<string, PullRequestEarliestVerifiedReview>();
    for (const candidate of eligibleRows) {
      const observation: PullRequestEarliestVerifiedReview = {
        runId: candidate.row.receipt.runId,
        caseId: candidate.row.result.caseId,
        headDigest: candidate.row.result.headDigest,
        receiptId: candidate.receiptId,
        admittedAtMs: candidate.row.admittedAtMs,
        publishedAtMs: candidate.publishedAtMs,
        durationMs: candidate.publishedAtMs - candidate.row.admittedAtMs,
        late: candidate.publishedAtMs - candidate.row.admittedAtMs > 80,
      };
      const preset = candidate.row.receipt.configuration.preset;
      const prior = expectedByPreset.get(preset);
      if (!prior || candidateOrder(observation, prior) < 0)
        expectedByPreset.set(preset, observation);
    }

    for (let permutation = 0; permutation < 4; permutation++) {
      const report = reviewLatencyByPullRequest({
        receipts: permute(receipts, permutation),
        admissions: permute(admissions, (permutation + 1) % 4),
        publications: permute(publications, (permutation + 2) % 4),
        mappings: permute(mappings, (permutation + 3) % 3),
        asOfMs: 200,
        deadlineMs: 80,
      });
      const base = firstReviewPresetEvidence({
        receipts: permute(receipts, permutation),
        admissions: permute(admissions, (permutation + 1) % 4),
        publications: permute(publications, (permutation + 2) % 4),
        asOfMs: 200,
        deadlineMs: 80,
      });

      for (const group of report.groups) {
        const preset = group.configuration.preset;
        const baseGroup = base.groups.find(
          (candidate) => candidate.configuration.preset === preset,
        )!;
        const latency = group.pullRequestLatency[0]!;
        expect(latency.earliestVerifiedReview).toEqual(expectedByPreset.get(preset));
        expect(latency.caseCount).toBe(preset === 'preset-a' ? 2 : 1);
        expect(latency.caseCount).toBe(
          rows.filter((row) => row.mapped && row.receipt.configuration.preset === preset).length,
        );
        expect(latency.observedCases).toBe(latency.caseCount);
        expect(latency.late).toBe(baseGroup.firstReview.late);
        expect(latency.pending).toBe(0);
        expect(latency.failed).toBe(0);
        expect(latency.missingAdmissionCount).toBe(0);
        expect(group.firstReview).toEqual(baseGroup.firstReview);
        expect(group.firstReview.sampleCount).toBe(baseGroup.firstReview.sampleCount);
        expect(baseGroup.firstReview.sampleCount).toBe(
          rows.filter((row) => row.receipt.configuration.preset === preset).length,
        );
        expect(baseGroup.firstReview.durationsMs.length).toBe(latency.observedCases);
        if (preset === 'preset-a') {
          expect(group.unresolvedMappings).toEqual([
            { runId: a3.runId, caseId: 'unmapped', headDigest: a3row.headDigest },
          ]);
          expect(group.unresolvedMappingCount).toBe(1);
        } else {
          expect(group.unresolvedMappings).toEqual([]);
          expect(group.unresolvedMappingCount).toBe(0);
        }
      }
    }
  });

  it('rejects a conflicting retry while exact publication retries remain idempotent', () => {
    const row = result('retry', 'retry-head');
    const r = receipt(9, 'preset-a', [row]);
    const adm = admission(r, row, 100);
    const exact = publication(adm, 'same-id', 200);
    const base = {
      receipts: [entry(r)],
      admissions: [adm],
      mappings: [mapping(r, row)],
      asOfMs: 200,
      deadlineMs: 100,
    };
    expect(
      reviewLatencyByPullRequest({ ...base, publications: [exact, { ...exact }] }).groups[0]!
        .pullRequestLatency[0]!.observedCases,
    ).toBe(1);
    expect(() =>
      reviewLatencyByPullRequest({
        ...base,
        publications: [exact, { ...exact, publishedAtMs: 201 }],
      }),
    ).toThrow('Conflicting publication receipt');
  });
});
