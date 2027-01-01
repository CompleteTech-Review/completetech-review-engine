import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { disciplinePresetDetection } from '../src/discipline-preset-detection.js';
import { disciplineBlockingPrecision } from '../src/discipline-blocking-precision.js';
import { disciplinePresetRates } from '../src/discipline-preset-rates.js';
import { disciplineQualitySummary } from '../src/discipline-quality-summary.js';
import type { DisciplineReceiptsInput } from '../src/discipline-receipts.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const digest = (value: unknown) => evaluationDocumentDigest(value);
const corpus = { id: 'quality-corpus', revision: 'v1', digest: digest('corpus') };
const config: Config = {
  mode: 'recorded-reference-v1',
  agent: 'reviewer',
  agentVersion: '2',
  preset: 'standard',
  presetVersion: '3',
  model: 'shared-name',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};
function result(
  caseId: string,
  options: { expected?: number; matched?: number; blockingFp?: number; clean?: boolean } = {},
): EvaluationCaseResult {
  const expected = options.expected ?? 0;
  const matched = options.matched ?? 0;
  const blockingFp = options.blockingFp ?? 0;
  const falsePositives = blockingFp;
  return {
    caseId,
    caseDigest: digest(caseId),
    headDigest: digest('head'),
    resultDigest: digest(options),
    status: 'completed',
    truePositives: matched,
    falsePositives,
    falseNegatives: expected - matched,
    blockingTruePositives: matched,
    blockingFalsePositives: blockingFp,
    expectedFindings: expected,
    actualFindings: matched + falsePositives,
    clean: options.clean ?? expected === 0,
    falseBlock: (options.clean ?? expected === 0) && blockingFp > 0,
    inlineComments: falsePositives,
    elapsedMs: 1,
    inputTokens: 0,
    outputTokens: 0,
  };
}
function receipt(
  id: string,
  results: EvaluationCaseResult[],
  selected = config,
  completed = true,
): EvaluationReceipt {
  const ordered = [...results].sort((a, b) => a.caseId.localeCompare(b.caseId));
  const outcome = {
    status: completed ? ('completed' as const) : ('failed' as const),
    metrics: completed ? aggregateEvaluationScores(ordered) : null,
  };
  return {
    runId: `00000000-0000-4000-8000-${id.padStart(12, '0')}`,
    corpusDigest: corpus.digest,
    configurationDigest: digest(selected),
    configuration: selected,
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
function batch(
  assignments: DisciplineReceiptsInput['assignments'],
  ...runs: EvaluationReceipt[]
): DisciplineReceiptsInput {
  return {
    corpus,
    assignments,
    runs: runs.map((value) => ({ receipt: value, configuration: value.configuration as Config })),
  };
}

describe('discipline quality summary', () => {
  it('joins full versioned identities and disciplines, preserves source denominators and separates failed runs', () => {
    const assignments = [
      { caseId: 'api-a', discipline: 'api' },
      { caseId: 'api-b', discipline: 'api' },
      { caseId: 'web-a', discipline: 'web' },
      { caseId: 'clean-a', discipline: 'web' },
    ];
    const first = receipt('1', [
      result('api-a', { expected: 1, matched: 1 }),
      result('api-b', { expected: 1, blockingFp: 1 }),
      result('web-a', { expected: 1, matched: 1 }),
      result('clean-a', { clean: true, blockingFp: 1 }),
    ]);
    const second = receipt('2', [
      result('api-a', { expected: 1, matched: 1 }),
      result('api-b', { expected: 1 }),
      result('web-a', { expected: 1 }),
      result('clean-a', { clean: true }),
    ]);
    const failed = receipt(
      '3',
      [
        result('api-a', { expected: 1, matched: 1 }),
        result('api-b', { expected: 1 }),
        result('web-a', { expected: 1, matched: 1 }),
        result('clean-a', { clean: true }),
      ],
      config,
      false,
    );
    const inputs = [batch(assignments, second, failed, first)];
    const summary = disciplineQualitySummary(inputs);
    const detection = disciplinePresetDetection(inputs).groups[0]!;
    const blocking = disciplineBlockingPrecision(inputs).groups[0]!;
    const rates = disciplinePresetRates(inputs).groups[0]!;
    expect(summary.groups).toHaveLength(1);
    const group = summary.groups[0]!;
    expect(group.runMembership).toEqual({
      detection: detection.completedRunIds,
      blockingPrecision: blocking.completedRunIds,
      presetRates: rates.completedRunIds,
    });
    expect(group.incompleteRuns.map((run) => [run.runId, run.status])).toEqual([
      [failed.runId, 'failed'],
    ]);
    for (const row of group.disciplines) {
      const d = detection.disciplines.find((item) => item.discipline === row.discipline)!;
      const b = blocking.disciplines.find((item) => item.discipline === row.discipline);
      const r = rates.disciplines.find((item) => item.discipline === row.discipline)!;
      expect([
        row.truePositives,
        row.falsePositives,
        row.falseNegatives,
        row.precisionDenominator,
        row.recallDenominator,
        row.precision,
        row.recall,
      ]).toEqual([
        d.truePositives,
        d.falsePositives,
        d.falseNegatives,
        d.precisionDenominator,
        d.recallDenominator,
        d.precision,
        d.recall,
      ]);
      expect([
        row.matchedBlockingFindings,
        row.assessedBlockingFindings,
        row.blockingPrecision,
      ]).toEqual(
        b
          ? [b.matchedBlockingFindings, b.assessedBlockingFindings, b.blockingPrecision]
          : [null, null, null],
      );
      expect([row.cleanCases, row.falseBlocks, row.falseBlockRate]).toEqual([
        r.cleanCases,
        r.falseBlocks,
        r.falseBlockRate,
      ]);
    }
    expect(group.disciplines.find((row) => row.discipline === 'web')).toMatchObject({
      precisionDenominator: 2,
      recallDenominator: 2,
      assessedBlockingFindings: 2,
      cleanCases: 2,
      falseBlocks: 1,
    });
  });

  it('keeps model revisions with the same name distinct and is stable when inputs are reordered', () => {
    const assignments = [{ caseId: 'case', discipline: 'api' }];
    const v1 = receipt('4', [result('case', { expected: 1, matched: 1 })]);
    const config2 = { ...config, modelVersion: '2' };
    const v2 = receipt('5', [result('case', { expected: 1 })], config2);
    const inputs = [batch(assignments, v1), batch(assignments, v2)];
    const forward = disciplineQualitySummary(inputs);
    expect(disciplineQualitySummary([...inputs].reverse())).toEqual(forward);
    expect(forward.groups.map((group) => [group.group.model, group.group.modelVersion])).toEqual([
      ['shared-name', '1'],
      ['shared-name', '2'],
    ]);
  });

  it('leaves blocking precision missing for a discipline with no assessed blocking predictions', () => {
    const assignments = [{ caseId: 'case', discipline: 'api' }];
    const run = receipt('6', [result('case', { clean: true })]);
    const row = disciplineQualitySummary([batch(assignments, run)]).groups[0]?.disciplines[0];
    expect(row).toMatchObject({
      blockingPrecision: null,
      matchedBlockingFindings: 0,
      assessedBlockingFindings: 0,
      precision: null,
      recall: null,
    });
  });
});
