import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { baselineCostEvidenceReport } from '../src/baseline-cost-evidence.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const hash = (value: string) => evaluationDocumentDigest(value);
const makeConfig = (index: number): Config => ({
  mode: 'recorded-reference-v1',
  agent: 'reviewer',
  agentVersion: String(index + 1),
  preset: 'standard',
  presetVersion: '1',
  model: 'model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
});
const result = (caseId: string): EvaluationCaseResult => ({
  caseId,
  caseDigest: hash(caseId),
  headDigest: hash('head'),
  resultDigest: hash('result'),
  status: 'completed',
  truePositives: 1,
  falsePositives: 0,
  falseNegatives: 0,
  blockingTruePositives: 1,
  blockingFalsePositives: 0,
  expectedFindings: 1,
  actualFindings: 1,
  clean: false,
  falseBlock: false,
  inlineComments: 1,
  elapsedMs: 10,
  inputTokens: 2,
  outputTokens: 1,
});
function makeReceipt(
  id: number,
  config: Config,
  results: EvaluationCaseResult[],
  failed = false,
): EvaluationReceipt {
  const outcome = {
    status: failed ? ('failed' as const) : ('completed' as const),
    metrics: failed ? null : aggregateEvaluationScores(results),
  };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash('corpus'),
    configurationDigest: evaluationDocumentDigest(config),
    configuration: config,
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

describe('baseline cost group index', () => {
  it('accumulates interleaved groups, counting exact replays once and preserving partial coverage', () => {
    const groups = Array.from({ length: 12 }, (_, index) => {
      const config = makeConfig(index);
      const casesByRun = [
        [`case-${index}-a`, `case-${index}-b`],
        [`case-${index}-c`, `case-${index}-d`],
      ];
      return {
        config,
        receipts: casesByRun.map((cases, runIndex) =>
          makeReceipt(index * 2 + runIndex + 1, config, cases.map(result)),
        ),
        casesByRun,
      };
    });
    const failed = makeReceipt(100, groups[3]!.config, [result('failed-case')], true);
    const interleaved = groups
      .map(({ receipts }, runIndex) => ({
        receipt: receipts[runIndex % 2]!,
        config: groups[runIndex]!.config,
      }))
      .concat(
        groups.map(({ receipts }, runIndex) => ({
          receipt: receipts[(runIndex + 1) % 2]!,
          config: groups[runIndex]!.config,
        })),
      )
      .concat([{ receipt: failed, config: groups[3]!.config }])
      .map(({ receipt, config }) => ({ receipt, configuration: config }))
      .concat([
        {
          receipt: { ...groups[0]!.receipts[0]!, replayed: true },
          configuration: groups[0]!.config,
        },
      ]);
    const mappings = groups.flatMap(({ receipts, casesByRun }, index) =>
      receipts.flatMap((receipt, runIndex) =>
        casesByRun[runIndex]!.map((caseId) => ({
          evaluationRunId: receipt.runId,
          caseId,
          repository: 'example/repo',
          pullRequestNumber: 200 + index,
          preset: 'standard',
        })),
      ),
    );
    const observations = groups.flatMap(({ receipts, casesByRun }, index) =>
      receipts.flatMap((receipt, runIndex) =>
        casesByRun[runIndex]!.filter(
          (_, caseIndex) => index !== 9 || runIndex === 0 || caseIndex === 0,
        ).map((caseId, caseIndex) => ({
          evaluationRunId: receipt.runId,
          caseId,
          reviewRunId: `review-${index}-${runIndex}-${caseIndex}`,
          completedAt: '2026-01-02T03:04:05Z',
          actualMicros: (index + 1) * 100 + (runIndex * 2 + caseIndex) * 25,
        })),
      ),
    );

    const report = baselineCostEvidenceReport({ evaluations: interleaved, mappings, observations });
    expect(report.groups).toHaveLength(groups.length);
    for (let index = 0; index < groups.length; index++) {
      const group = report.groups.find(
        (item) => item.configuration.agentVersion === String(index + 1),
      );
      const expected = 4;
      const observed = index === 9 ? 3 : expected;
      expect(group?.costCoverage).toEqual({
        completedCases: expected,
        mappedCases: expected,
        observedCases: observed,
        complete: observed === expected,
      });
      if (observed === expected) {
        const total = (index + 1) * 400 + 150;
        expect(group?.costPerPr).toMatchObject({
          pullRequests: 1,
          runs: 4,
          totalActualMicros: total,
          averageActualMicros: total,
        });
      } else {
        expect(group?.costPerPr).toBeNull();
        expect(group?.costPerPrStatus).toBe('not_measured');
      }
    }
  });
});
