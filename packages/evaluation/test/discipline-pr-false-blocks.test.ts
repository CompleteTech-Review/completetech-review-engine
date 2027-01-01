import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { groupedReceiptReport } from '../src/grouped-receipt-report.js';
import { disciplinePrFalseBlocks } from '../src/discipline-pr-false-blocks.js';
import type { DisciplineReceiptsInput } from '../src/discipline-receipts.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const digest = (x: unknown) => evaluationDocumentDigest(x);
const corpus = { id: 'corpus', revision: 'v1', digest: digest('corpus') };
const config: Config = {
  mode: 'recorded-reference-v1',
  agent: 'agent',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '1',
  model: 'model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};
function result(caseId: string, clean: boolean, falseBlock = false) {
  const tp = clean ? 0 : 1;
  const fp = clean && falseBlock ? 1 : 0;
  return {
    caseId,
    caseDigest: digest(caseId),
    headDigest: digest('head'),
    resultDigest: digest([caseId, clean, falseBlock]),
    status: 'completed' as const,
    truePositives: tp,
    falsePositives: fp,
    falseNegatives: 0,
    blockingTruePositives: tp,
    blockingFalsePositives: fp,
    expectedFindings: tp,
    actualFindings: tp + fp,
    clean,
    falseBlock,
    inlineComments: fp,
    elapsedMs: 1,
    inputTokens: 0,
    outputTokens: 0,
  };
}
function receipt(
  id: string,
  results: ReturnType<typeof result>[],
  complete = true,
): EvaluationReceipt {
  const ordered = [...results].sort((a, b) => a.caseId.localeCompare(b.caseId));
  const outcome = {
    status: complete ? ('completed' as const) : ('failed' as const),
    metrics: complete ? aggregateEvaluationScores(ordered) : null,
  };
  return {
    runId: `00000000-0000-4000-8000-${id.padStart(12, '0')}`,
    corpusDigest: corpus.digest,
    configurationDigest: digest(config),
    configuration: config,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: digest('runner'),
    },
    baselineRunId: null,
    epoch: '1',
    outcome,
    results: ordered,
    evidenceDigest: digest({ outcome, results: ordered }),
    replayed: false,
  };
}
const batch = (
  assignments: DisciplineReceiptsInput['assignments'],
  ...rs: EvaluationReceipt[]
): DisciplineReceiptsInput => ({
  corpus,
  assignments,
  runs: rs.map((r) => ({ receipt: r, configuration: config })),
});
const mapping = (
  run: EvaluationReceipt,
  caseId: string,
  repository: string,
  pullRequestNumber: number,
) => ({ evaluationRunId: run.runId, caseId, repository, pullRequestNumber, preset: 'standard' });

describe('discipline PR false blocks', () => {
  it('counts clean PRs once per discipline after whole-PR cleanliness, keeps repos distinct and surfaces mixed labels', () => {
    const assignments = [
      { caseId: 'a', discipline: 'api' },
      { caseId: 'b', discipline: 'api' },
      { caseId: 'c', discipline: 'web' },
      { caseId: 'd', discipline: 'api' },
    ];
    const run = receipt('1', [
      result('a', true, true),
      result('b', true, false),
      result('c', true, true),
      result('d', true, false),
    ]);
    const report = disciplinePrFalseBlocks({
      batches: [batch(assignments, run)],
      mappings: [
        mapping(run, 'a', 'org/one', 7),
        mapping(run, 'b', 'org/one', 7),
        mapping(run, 'c', 'org/one', 7),
        mapping(run, 'd', 'org/two', 7),
      ],
    });
    expect(report.groups[0]?.disciplines).toEqual([
      {
        discipline: 'api',
        cleanCases: 3,
        falseBlocks: 1,
        missingCases: 0,
        cleanPullRequests: 2,
        falseBlockedPullRequests: 1,
        falseBlockRate: 1 / 3,
        cleanPullRequestFalseBlockRate: 0.5,
        mixedPullRequests: 1,
        ambiguousPullRequests: 0,
      },
      {
        discipline: 'web',
        cleanCases: 1,
        falseBlocks: 1,
        missingCases: 0,
        cleanPullRequests: 1,
        falseBlockedPullRequests: 1,
        falseBlockRate: 1,
        cleanPullRequestFalseBlockRate: 1,
        mixedPullRequests: 1,
        ambiguousPullRequests: 0,
      },
    ]);
  });

  it('does not count a clean case when another case on the same PR is non-clean; repeated receipts count once', () => {
    const assignments = [
      { caseId: 'clean', discipline: 'api' },
      { caseId: 'seeded', discipline: 'api' },
    ];
    const run = receipt('2', [result('clean', true, true), result('seeded', false)]);
    const report = disciplinePrFalseBlocks({
      batches: [batch(assignments, run, { ...run, replayed: true })],
      mappings: [mapping(run, 'clean', 'org/repo', 42), mapping(run, 'seeded', 'org/repo', 42)],
    });
    expect(report.groups[0]?.completedRuns).toBe(1);
    expect(report.groups[0]?.disciplines[0]).toMatchObject({
      cleanPullRequests: 0,
      falseBlockedPullRequests: 0,
      falseBlockRate: 1,
      cleanPullRequestFalseBlockRate: null,
    });
  });

  it('keeps incomplete runs out of denominators and returns null for zero clean denominator', () => {
    const assignments = [{ caseId: 'seeded', discipline: 'api' }];
    const run = receipt('3', [result('seeded', false)]);
    const incomplete = receipt('4', [], false);
    const report = disciplinePrFalseBlocks({
      batches: [batch(assignments, run, incomplete)],
      mappings: [mapping(run, 'seeded', 'org/repo', 1)],
    });
    expect(report.groups[0]?.incompleteRuns).toHaveLength(1);
    expect(report.groups[0]?.disciplines[0]).toMatchObject({
      cleanPullRequests: 0,
      cleanPullRequestFalseBlockRate: null,
    });
  });

  it('surfaces missing case mappings and withholds the PR rate', () => {
    const assignments = [
      { caseId: 'mapped', discipline: 'api' },
      { caseId: 'missing', discipline: 'api' },
    ];
    const run = receipt('6', [result('mapped', true, true), result('missing', true)]);
    const report = disciplinePrFalseBlocks({
      batches: [batch(assignments, run)],
      mappings: [mapping(run, 'mapped', 'org/repo', 3)],
    });
    expect(report.groups[0]?.disciplines[0]).toMatchObject({
      missingCases: 1,
      cleanPullRequests: 1,
      cleanPullRequestFalseBlockRate: null,
    });
  });

  it('matches whole-cohort clean case totals for a single discipline fixture', () => {
    const assignments = [
      { caseId: 'x', discipline: 'api' },
      { caseId: 'y', discipline: 'api' },
    ];
    const run = receipt('5', [result('x', true, true), result('y', true)]);
    const cohort = groupedReceiptReport([{ receipt: run, configuration: config }]).groups[0]!;
    const report = disciplinePrFalseBlocks({
      batches: [batch(assignments, run)],
      mappings: [mapping(run, 'x', 'org/repo', 9), mapping(run, 'y', 'org/repo', 9)],
    });
    expect(report.groups[0]?.disciplines[0]).toMatchObject({
      cleanCases: cohort.metrics?.cleanCases,
      falseBlocks: cohort.metrics?.falseBlocks,
      falseBlockRate: cohort.metrics?.falseBlockRate,
    });
    expect(report.groups[0]?.disciplines[0]?.cleanPullRequests).toBe(1);
  });
});
