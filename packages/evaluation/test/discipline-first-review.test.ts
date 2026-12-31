import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationReceipt,
} from '@ctr/db';
import type { EvaluationCasePullRequestMapping } from '../src/baseline-cost-evidence.js';
import { disciplineFirstReview } from '../src/discipline-first-review.js';
import type { DisciplineCaseAssignment } from '../src/discipline-corpus-metrics.js';
import type { GroupedReceiptInput } from '../src/grouped-receipt-report.js';
import { aggregateEvaluationScores } from '../src/scoring.js';

const hash = (value: string) => evaluationDocumentDigest(value);
const configuration = {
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
function receipt(
  id: number,
  results: EvaluationCaseResult[],
  status: 'completed' | 'failed' = 'completed',
): EvaluationReceipt {
  const outcome =
    status === 'completed'
      ? { status, metrics: aggregateEvaluationScores(results) }
      : { status, metrics: null };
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
    results,
    evidenceDigest: evaluationDocumentDigest({
      outcome,
      results: [...results].sort((a, b) => a.caseId.localeCompare(b.caseId)),
    }),
    replayed: false,
  } as EvaluationReceipt;
}
const entry = (r: EvaluationReceipt): GroupedReceiptInput => ({
  receipt: r,
  configuration: r.configuration as typeof configuration,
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
  ...a,
  receiptId,
  publishedAtMs,
  verified: true as const,
});
const mapping = (
  r: EvaluationReceipt,
  item: EvaluationCaseResult,
  pullRequestNumber: number,
): EvaluationCasePullRequestMapping => ({
  evaluationRunId: r.runId,
  caseId: item.caseId,
  repository: 'org/repo',
  pullRequestNumber,
  preset: configuration.preset,
});
const assignment = (caseId: string, discipline: string): DisciplineCaseAssignment => ({
  caseId,
  discipline,
});

describe('discipline first review', () => {
  it('keeps overlapping disciplines and independent heads, retries, cutoff, and statuses distinct', () => {
    const r = receipt(1, [
      result('shared', 'head-1'),
      result('second', 'head-2'),
      result('failed', 'head-3'),
      result('missing', 'head-4'),
    ]);
    const [shared, second, failed, missing] = r.results;
    const a1 = admission(r, shared!, 100);
    const a2 = admission(r, second!, 400);
    const a3 = admission(r, failed!, 200, 250);
    const a4 = admission(r, missing!, 300);
    const input = {
      receipts: [entry(r)],
      assignments: [
        assignment('shared', 'api'),
        assignment('shared', 'web'),
        assignment('second', 'api'),
        assignment('failed', 'api'),
        assignment('missing', 'api'),
      ],
      mappings: [
        mapping(r, shared!, 9),
        mapping(r, second!, 9),
        mapping(r, failed!, 9),
        mapping(r, missing!, 9),
      ],
      admissions: [a1, a2, a3, a4],
      publications: [
        publication(a1, 'after-cutoff', 501),
        publication(a2, 'on-cutoff', 500),
        publication(a1, 'retry-first', 220),
        publication(a1, 'retry-first', 220),
      ],
      asOfMs: 500,
      deadlineMs: 100,
    };
    const report = disciplineFirstReview(input);
    const api = report.groups.find((g) => g.discipline === 'api')!;
    const web = report.groups.find((g) => g.discipline === 'web')!;
    expect(api.caseCount).toBe(4);
    expect(api.pullRequestLatency[0]).toMatchObject({
      caseCount: 4,
      observedCases: 2,
      pending: 1,
      failed: 1,
      late: 3,
      missingAdmissionCount: 0,
      earliestVerifiedReview: {
        caseId: 'shared',
        headDigest: shared!.headDigest,
        admittedAtMs: 100,
        publishedAtMs: 220,
      },
    });
    expect(api.pullRequestLatency[0]!.late).toBe(3);
    expect(web.pullRequestLatency[0]).toMatchObject({
      caseCount: 1,
      observedCases: 1,
      earliestVerifiedReview: { caseId: 'shared', headDigest: shared!.headDigest },
    });
    expect(
      disciplineFirstReview({
        ...input,
        assignments: [...input.assignments].reverse(),
        publications: [...input.publications].reverse(),
      }),
    ).toEqual(report);
  });

  it('counts missing admissions and mapping evidence, and excludes incomplete evaluations', () => {
    const r = receipt(2, [result('mapped', 'head-a'), result('unmapped', 'head-b')]);
    const failedRun = receipt(3, [result('incomplete-only', 'head-c')], 'failed');
    const report = disciplineFirstReview({
      receipts: [entry(r), entry(failedRun)],
      assignments: [assignment('mapped', 'api'), assignment('unmapped', 'api')],
      mappings: [mapping(r, r.results[0]!, 12)],
      admissions: [admission(r, r.results[1]!, 100)],
      publications: [],
      asOfMs: 1000,
      deadlineMs: 100,
    });
    expect(report.groups).toHaveLength(1);
    expect(report.groups[0]).toMatchObject({
      discipline: 'api',
      caseCount: 2,
      missingMappingCount: 1,
      unresolvedMappingCount: 1,
    });
    expect(report.groups[0]!.pullRequestLatency[0]).toMatchObject({
      caseCount: 0,
      missingAdmissionCount: 1,
    });
    expect(() =>
      disciplineFirstReview({
        receipts: [entry(failedRun)],
        assignments: [assignment('incomplete-only', 'api')],
        mappings: [],
        admissions: [],
        publications: [],
        asOfMs: 1000,
        deadlineMs: 100,
      }),
    ).toThrow(/completed recorded case/);
  });
});
