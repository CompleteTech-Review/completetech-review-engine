import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { composeConsolidatedReview, runMockReview } from '@ctr/review';
import type { MockReviewResult } from '@ctr/review';
import { evaluationHeadSha, type LoadedEvaluationCase } from '../src/corpus.js';
import { groupedReceiptReport } from '../src/grouped-receipt-report.js';
import { aggregateEvaluationScores, scoreEvaluationCase } from '../src/scoring.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const tenantId = '10000000-0000-4000-8000-000000000001';
const configuration = (preset: string): RecordedConfiguration => ({
  mode: 'recorded-reference-v1',
  agent: 'reviewer',
  agentVersion: '1',
  preset,
  presetVersion: '1',
  model: 'synthetic-model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 10000,
});

function makeCase(
  id: string,
  paths: readonly string[],
  expected: LoadedEvaluationCase['expected'],
): LoadedEvaluationCase {
  return {
    id,
    caseDigest: hash(`case:${id}`),
    baseDigest: hash(`base:${id}`),
    headDigest: hash(`head:${id}`),
    diffDigest: hash(`diff:${id}`),
    repository: 'synthetic/synthetic-review-example',
    path: paths[0]!,
    headContent: '',
    expected,
  };
}

async function scoreCase(
  item: LoadedEvaluationCase,
  contents: readonly { path: string; content: string }[],
  blockingIndices: readonly number[],
): Promise<EvaluationCaseResult> {
  const base = await runMockReview({
    tenantId,
    repository: item.repository,
    pullRequestNumber: 1,
    headSha: evaluationHeadSha(item.headDigest),
    files: contents,
    reviewEventPolicy: 'state_driven',
  });
  const blocking = new Set(blockingIndices);
  const findings = base.findings.map((finding) => ({ ...finding, line: 1 }));
  const evaluations = findings.map((finding, index) => ({
    findingId: finding.id,
    blocking: blocking.has(index),
    reason: blocking.has(index) ? 'Synthetic blocking label.' : 'Synthetic advisory label.',
  }));
  const isBlocking = evaluations.some((evaluation) => evaluation.blocking);
  const result: MockReviewResult = {
    ...base,
    findings,
    decision: {
      ...base.decision,
      outcome: isBlocking ? 'blocking' : 'non_blocking',
      blocking: isBlocking,
      evaluations,
    },
    workflowState: {
      ...base.workflowState,
      state: isBlocking ? 'changes_requested' : 'approved',
      blocking: isBlocking,
      requiresHuman: false,
    },
  };
  const publication = composeConsolidatedReview(result);
  return scoreEvaluationCase(item, result, publication, 10);
}

function receipt(
  id: number,
  config: RecordedConfiguration,
  results: EvaluationCaseResult[],
  complete = true,
): EvaluationReceipt {
  const outcome = {
    status: complete ? ('completed' as const) : ('failed' as const),
    metrics: complete ? aggregateEvaluationScores(results) : null,
  };
  const ordered = [...results].sort((a, b) => a.caseId.localeCompare(b.caseId));
  return {
    runId: `10000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash('blocking-denominator-cohort'),
    configurationDigest: evaluationDocumentDigest(config),
    configuration: config,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: hash('synthetic-blocking-runner'),
    },
    baselineRunId: null,
    epoch: '1',
    outcome,
    results: ordered,
    evidenceDigest: evaluationDocumentDigest({ outcome, results: ordered }),
    replayed: false,
  };
}

describe('preset blocking denominator recorded replay', () => {
  it('pools blocker findings separately from affected clean cases across uneven runs', async () => {
    const standard = configuration('standard');
    const quiet = configuration('quiet');
    const clean = makeCase('clean-multiple', ['src/a.ts', 'src/b.ts'], []);
    const seeded = makeCase(
      'seeded',
      ['src/seeded.ts'],
      [
        {
          file: 'src/seeded.ts',
          severity: 'blocker',
          title: 'Expected seeded vulnerability',
          line: 1,
        },
      ],
    );
    const advisory = makeCase(
      'advisory-true-positive',
      ['src/advisory.ts'],
      [
        {
          file: 'src/advisory.ts',
          severity: 'blocker',
          title: 'Avoid eval() on untrusted input',
          line: 1,
        },
      ],
    );
    const cleanMultiResult = await scoreCase(
      clean,
      [
        { path: 'src/a.ts', content: 'export const a = (x: string) => eval(x);' },
        { path: 'src/b.ts', content: 'export const b = (x: string) => eval(x);' },
      ],
      [0, 1],
    );
    const seededResult = await scoreCase(
      seeded,
      [{ path: 'src/seeded.ts', content: 'export const x = (v: string) => eval(v);' }],
      [0],
    );
    const advisoryResult = await scoreCase(
      advisory,
      [{ path: 'src/advisory.ts', content: 'export const x = (v: string) => eval(v);' }],
      [],
    );
    const quietSeededOne = makeCase(
      'quiet-seeded-one',
      ['src/quiet.ts'],
      [
        {
          file: 'src/quiet.ts',
          severity: 'blocker',
          title: 'Expected first quiet vulnerability',
          line: 1,
        },
      ],
    );
    const quietSeeded = makeCase(
      'quiet-seeded',
      ['src/quiet-seeded.ts'],
      [
        {
          file: 'src/quiet-seeded.ts',
          severity: 'blocker',
          title: 'Expected quiet vulnerability',
          line: 1,
        },
      ],
    );
    const quietSeededOneResult = await scoreCase(
      quietSeededOne,
      [{ path: 'src/quiet.ts', content: 'export const value = 1;' }],
      [],
    );
    const quietAdvisoryResult = await scoreCase(
      quietSeeded,
      [{ path: 'src/quiet-seeded.ts', content: 'export const x = (v: string) => eval(v);' }],
      [],
    );

    const standardFirst = receipt(1, standard, [cleanMultiResult, seededResult, advisoryResult]);
    const standardSecond = receipt(2, standard, [quietSeededOneResult]);
    const standardIncomplete = receipt(3, standard, [quietAdvisoryResult], false);
    const quietRun = receipt(4, quiet, [quietSeededOneResult, quietAdvisoryResult]);
    const inputs = [
      { receipt: standardFirst, configuration: standard },
      { receipt: standardSecond, configuration: standard },
      { receipt: standardIncomplete, configuration: standard },
      { receipt: quietRun, configuration: quiet },
    ];
    const report = groupedReceiptReport(inputs);
    const replay = groupedReceiptReport([...inputs].reverse());

    // Independent label hand count: two blockers hit one clean case and one hits a
    // seeded case. The true positive is advisory, so only the seeded case has a match.
    expect(cleanMultiResult).toMatchObject({
      truePositives: 0,
      falsePositives: 4,
      blockingFalsePositives: 2,
      clean: true,
      falseBlock: true,
    });
    expect(seededResult).toMatchObject({
      truePositives: 0,
      falsePositives: 2,
      blockingFalsePositives: 1,
      clean: false,
      falseBlock: false,
    });
    expect(advisoryResult).toMatchObject({ truePositives: 1, blockingTruePositives: 0 });
    expect(report).toEqual(replay);
    expect(report.groups).toHaveLength(2);
    expect(report.groups.find((group) => group.configuration.preset === 'standard')).toMatchObject({
      completedRuns: 2,
      completedCases: 4,
      incompleteRuns: [{ runId: standardIncomplete.runId, status: 'failed' }],
      metrics: {
        truePositives: 1,
        falsePositives: 8,
        falseNegatives: 2,
        blockingTruePositives: 0,
        blockingFalsePositives: 3,
        blockingPrecision: 0,
        cleanCases: 1,
        falseBlocks: 1,
        falseBlockRate: 1,
      },
    });
    expect(report.groups.find((group) => group.configuration.preset === 'quiet')).toMatchObject({
      completedRuns: 1,
      completedCases: 2,
      metrics: {
        falsePositives: 3,
        blockingTruePositives: 0,
        blockingFalsePositives: 0,
        blockingPrecision: null,
        cleanCases: 0,
        falseBlocks: 0,
        falseBlockRate: null,
      },
    });
  });
});
