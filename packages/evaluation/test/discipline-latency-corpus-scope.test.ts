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
function receipt(
  id: number,
  corpus: string,
  results: EvaluationCaseResult[],
  status: 'completed' | 'failed' = 'completed',
): EvaluationReceipt {
  const outcome =
    status === 'completed'
      ? { status, metrics: aggregateEvaluationScores(results) }
      : { status, metrics: null };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash(corpus),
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
const assignment = (caseId: string, discipline: string): DisciplineCaseAssignment => ({
  caseId,
  discipline,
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
const admission = (r: EvaluationReceipt, item: EvaluationCaseResult) => ({
  runId: r.runId,
  caseId: item.caseId,
  corpusDigest: r.corpusDigest,
  configurationDigest: r.configurationDigest,
  headDigest: item.headDigest,
  admittedAtMs: 100,
  failedAtMs: null,
});

describe('discipline first review corpus scope', () => {
  it('rejects a reused local case ID across different completed corpora before returning groups', () => {
    const first = receipt(1, 'corpus-one', [result('reused')]);
    const second = receipt(2, 'corpus-two', [result('reused', 'other-head')]);
    expect(() =>
      disciplineFirstReview({
        receipts: [entry(first), entry(second)],
        assignments: [assignment('reused', 'api')],
        mappings: [mapping(first, first.results[0]!, 11), mapping(second, second.results[0]!, 22)],
        admissions: [admission(first, first.results[0]!), admission(second, second.results[0]!)],
        publications: [],
        asOfMs: 1000,
        deadlineMs: 100,
      }),
    ).toThrow(/ambiguous across corpus digests/);
  });

  it('keeps assignments, missing mappings, and unresolved admissions in their corpus across input order', () => {
    const first = receipt(3, 'corpus-one', [result('mapped')]);
    const second = receipt(4, 'corpus-two', [result('unmapped')]);
    const input = {
      receipts: [entry(first), entry(second)],
      assignments: [assignment('mapped', 'api'), assignment('unmapped', 'web')],
      mappings: [mapping(first, first.results[0]!, 11)],
      admissions: [admission(first, first.results[0]!), admission(second, second.results[0]!)],
      publications: [],
      asOfMs: 1000,
      deadlineMs: 100,
    };
    const report = disciplineFirstReview(input);
    expect(report.groups).toHaveLength(2);
    expect(report.groups.find((group) => group.discipline === 'api')).toMatchObject({
      corpusDigest: first.corpusDigest,
      caseCount: 1,
      missingMappingCount: 0,
      unresolvedMappingCount: 0,
    });
    expect(report.groups.find((group) => group.discipline === 'web')).toMatchObject({
      corpusDigest: second.corpusDigest,
      caseCount: 1,
      missingMappingCount: 1,
      unresolvedMappingCount: 1,
      unresolvedMappings: [{ runId: second.runId, caseId: 'unmapped' }],
    });
    expect(
      disciplineFirstReview({
        ...input,
        receipts: [...input.receipts].reverse(),
        assignments: [...input.assignments].reverse(),
        mappings: [...input.mappings].reverse(),
        admissions: [...input.admissions].reverse(),
      }),
    ).toEqual(report);
  });

  it('ignores incomplete-only corpus occurrences and accepts independently assigned corpus versions', () => {
    const complete = receipt(5, 'corpus-one', [result('local-a')]);
    const incomplete = receipt(6, 'corpus-two', [result('local-a')], 'failed');
    const independent = receipt(7, 'corpus-two', [result('local-b')]);
    const report = disciplineFirstReview({
      receipts: [entry(complete), entry(incomplete), entry(independent)],
      assignments: [assignment('local-a', 'api'), assignment('local-b', 'web')],
      mappings: [
        mapping(complete, complete.results[0]!, 31),
        mapping(independent, independent.results[0]!, 32),
      ],
      admissions: [],
      publications: [],
      asOfMs: 1000,
      deadlineMs: 100,
    });
    expect(report.groups).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          corpusDigest: complete.corpusDigest,
          discipline: 'api',
          caseCount: 1,
        }),
        expect.objectContaining({
          corpusDigest: independent.corpusDigest,
          discipline: 'web',
          caseCount: 1,
        }),
      ]),
    );
  });
});
