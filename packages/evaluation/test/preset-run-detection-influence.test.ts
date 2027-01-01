import { describe, expect, it } from 'vitest';
import { evaluationDocumentDigest as digest, type EvaluationCaseResult } from '@ctr/db';
import { groupedReceiptReport, type GroupedReceiptInput } from '../src/grouped-receipt-report.js';
import { presetRunDetectionInfluence } from '../src/preset-run-detection-influence.js';
import { aggregateEvaluationScores } from '../src/scoring.js';

const configuration: GroupedReceiptInput['configuration'] = {
  mode: 'recorded-reference-v1',
  agent: 'reviewer',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '1',
  model: 'recorded-model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};

function result(caseId: string, tp: number, fp: number, fn = 0): EvaluationCaseResult {
  const clean = tp + fn === 0;
  return {
    caseId,
    caseDigest: digest(caseId),
    headDigest: digest('head'),
    resultDigest: digest([caseId, tp, fp, fn]),
    status: 'completed',
    truePositives: tp,
    falsePositives: fp,
    falseNegatives: fn,
    blockingTruePositives: tp,
    blockingFalsePositives: fp,
    actualFindings: tp + fp,
    expectedFindings: tp + fn,
    clean,
    falseBlock: clean && fp > 0,
    inlineComments: 0,
    elapsedMs: 10,
    inputTokens: 2,
    outputTokens: 1,
  };
}

function run(
  id: number,
  results: EvaluationCaseResult[],
  config = configuration,
  status: 'completed' | 'failed' | 'timed_out' = 'completed',
): GroupedReceiptInput {
  const outcome = {
    status,
    metrics: status === 'completed' ? aggregateEvaluationScores(results) : null,
  };
  return {
    configuration: config,
    receipt: {
      runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
      corpusDigest: digest('corpus'),
      configuration: config,
      configurationDigest: digest(config),
      runtimeProvenance: {
        runnerVersion: 'ctr-eval/recorded-reference-v1',
        nodeVersion: 'v24',
        executableDigest: digest('runner'),
      },
      baselineRunId: null,
      epoch: '1',
      outcome,
      results,
      evidenceDigest: digest({
        outcome,
        results: results.toSorted((a, b) => a.caseId.localeCompare(b.caseId)),
      }),
      replayed: false,
    },
  };
}

function replay(input: GroupedReceiptInput): GroupedReceiptInput {
  return {
    ...input,
    receipt: { ...input.receipt, replayed: true, results: input.receipt.results.toReversed() },
  };
}

describe('preset run detection influence', () => {
  it('matches independent pooled regrouping for each distinct completed run omitted', () => {
    const large = run(1, [result('many', 8, 2, 2), result('clean-a', 0, 1)]);
    const small = run(2, [result('few', 1, 0, 3)], { ...configuration, perCaseTimeoutMs: 500 });
    const misses = run(3, [result('missed', 0, 0, 2)]);
    const stopped = run(4, [result('stopped', 1, 5)], configuration, 'timed_out');
    const v2 = { ...configuration, presetVersion: '2' };
    const separate = run(5, [result('separate', 2, 1, 1)], v2);
    const inputs = [large, replay(large), stopped, small, misses, separate];
    const original = structuredClone(inputs);
    const report = presetRunDetectionInfluence(inputs);
    expect(inputs).toEqual(original);
    expect(report.groups.map(({ runs: _runs, ...group }) => group)).toEqual(
      groupedReceiptReport(inputs).groups,
    );
    expect(report.groups).toHaveLength(2);
    expect(report.groups[0]).toMatchObject({
      metrics: {
        truePositives: 9,
        falsePositives: 3,
        falseNegatives: 7,
        precision: 0.75,
        recall: 9 / 16,
      },
      incompleteRuns: [{ runId: stopped.receipt.runId, status: 'timed_out' }],
      runs: [
        {
          runId: large.receipt.runId,
          truePositives: 8,
          falsePositives: 3,
          falseNegatives: 2,
          withoutRun: {
            truePositives: 1,
            falsePositives: 0,
            falseNegatives: 5,
            precision: 1,
            recall: 1 / 6,
          },
        },
        {
          runId: small.receipt.runId,
          withoutRun: {
            truePositives: 8,
            falsePositives: 3,
            falseNegatives: 4,
            precision: 8 / 11,
            recall: 2 / 3,
          },
        },
        {
          runId: misses.receipt.runId,
          withoutRun: {
            truePositives: 9,
            falsePositives: 3,
            falseNegatives: 5,
            precision: 0.75,
            recall: 9 / 14,
          },
        },
      ],
    });
    expect(report.groups[1]).toMatchObject({
      configuration: v2,
      runs: [{ withoutRun: { precision: null, recall: null } }],
    });

    for (const group of report.groups) {
      for (const row of group.runs) {
        const regrouped = groupedReceiptReport(
          inputs.filter(({ receipt }) => receipt.runId !== row.runId),
        ).groups.find(
          (candidate) =>
            candidate.configuration.presetVersion === group.configuration.presetVersion,
        );
        expect(row.withoutRun).toEqual({
          truePositives: regrouped?.metrics?.truePositives ?? 0,
          falsePositives: regrouped?.metrics?.falsePositives ?? 0,
          falseNegatives: regrouped?.metrics?.falseNegatives ?? 0,
          precision: regrouped?.metrics?.precision ?? null,
          recall: regrouped?.metrics?.recall ?? null,
        });
      }
    }
  });

  it('preserves exact version groups and pooled weighting when run sizes differ', () => {
    const versionA = { ...configuration, presetVersion: 'A' };
    const versionB = { ...configuration, presetVersion: 'B' };
    const aLarge = run(10, [result('a-large', 0, 100, 100)], versionA);
    const aGood1 = run(11, [result('a-good-1', 9, 1)], versionA);
    const aGood2 = run(12, [result('a-good-2', 9, 1)], versionA);
    const b1 = run(13, [result('b-1', 5, 5, 5)], versionB);
    const b2 = run(14, [result('b-2', 5, 5, 5)], versionB);
    const { groups } = presetRunDetectionInfluence([aLarge, aGood1, aGood2, b1, b2]);
    const pooledA = groups.find((group) => group.configuration.presetVersion === 'A')!;
    const pooledB = groups.find((group) => group.configuration.presetVersion === 'B')!;
    const meanA = (0 + 0.9 + 0.9) / 3;
    const meanB = (0.5 + 0.5) / 2;
    expect(pooledA.metrics?.precision).toBeLessThan(pooledB.metrics!.precision!);
    expect(meanA).toBeGreaterThan(meanB);
  });

  it('handles empty input and validates conflicting replay receipts before omission', () => {
    expect(presetRunDetectionInfluence([])).toEqual({ version: 1, groups: [] });
    const first = run(20, [result('one', 1, 0)]);
    const conflict = run(20, [result('two', 0, 1)]);
    expect(() => presetRunDetectionInfluence([first, conflict])).toThrow('Conflicting receipts');
  });
});
