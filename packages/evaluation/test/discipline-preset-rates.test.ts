import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import type { DisciplineReceiptsInput } from '../src/discipline-receipts.js';
import { disciplinePresetRates } from '../src/discipline-preset-rates.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

const digest = (value: unknown) => evaluationDocumentDigest(value);
const corpusA = { id: 'review-corpus', revision: 'v1', digest: digest('corpus-a') };
const corpusB = { id: 'review-corpus', revision: 'v2', digest: digest('corpus-b') };

const baseConfig: RecordedConfiguration = {
  mode: 'recorded-reference-v1',
  agent: 'reviewer',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '1',
  model: 'model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};

function caseResult(
  caseId: string,
  options: {
    clean?: boolean;
    falseBlock?: boolean;
    advisoryFindings?: number;
  } = {},
): EvaluationCaseResult {
  const clean = options.clean ?? false;
  const falseBlock = options.falseBlock ?? false;
  const advisoryFindings = options.advisoryFindings ?? 0;
  const truePositives = clean ? 0 : 1;
  const falsePositives = advisoryFindings + (clean && falseBlock ? 1 : 0);
  const blockingFalsePositives = clean && falseBlock ? 1 : 0;
  return {
    caseId,
    caseDigest: digest(caseId),
    headDigest: digest('head'),
    resultDigest: digest(`${caseId}-${clean}-${falseBlock}-${advisoryFindings}`),
    status: 'completed',
    truePositives,
    falsePositives,
    falseNegatives: 0,
    blockingTruePositives: truePositives,
    blockingFalsePositives,
    expectedFindings: truePositives,
    actualFindings: truePositives + falsePositives,
    clean,
    falseBlock,
    inlineComments: falsePositives,
    elapsedMs: 1,
    inputTokens: 0,
    outputTokens: 0,
  };
}

function makeReceipt(
  id: string,
  results: EvaluationCaseResult[],
  options: {
    complete?: boolean;
    config?: RecordedConfiguration;
    corpusDigest?: string;
    replayed?: boolean;
  } = {},
): EvaluationReceipt {
  const config = options.config ?? baseConfig;
  const ordered = [...results].sort((a, b) => a.caseId.localeCompare(b.caseId));
  const complete = options.complete ?? true;
  const outcome = {
    status: complete ? ('completed' as const) : ('failed' as const),
    metrics: complete ? aggregateEvaluationScores(ordered) : null,
  };
  return {
    runId: `00000000-0000-4000-8000-${id.padStart(12, '0')}`,
    corpusDigest: options.corpusDigest ?? corpusA.digest,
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
    replayed: options.replayed ?? false,
  };
}

function batch(
  corpus: DisciplineReceiptsInput['corpus'],
  assignments: DisciplineReceiptsInput['assignments'],
  ...runs: EvaluationReceipt[]
): DisciplineReceiptsInput {
  return {
    corpus,
    assignments,
    runs: runs.map((receipt) => ({
      receipt,
      configuration: receipt.configuration as RecordedConfiguration,
    })),
  };
}

describe('discipline preset rates', () => {
  it('pools unequal clean-case denominators before dividing instead of averaging run rates', () => {
    const assignments = [
      { caseId: 'api-1', discipline: 'api' },
      { caseId: 'api-2', discipline: 'api' },
      { caseId: 'api-3', discipline: 'api' },
      { caseId: 'web-1', discipline: 'web' },
    ];
    // Run 1: api has 1 clean case (1 false block => 1.0); web has 1 clean case (0 false blocks => 0.0).
    const run1 = makeReceipt('1', [
      caseResult('api-1', { clean: true, falseBlock: true }),
      caseResult('api-2', { clean: false }),
      caseResult('api-3', { clean: false }),
      caseResult('web-1', { clean: true, falseBlock: false }),
    ]);
    // Run 2: api has 3 clean cases (0 false blocks => 0.0); web has 0 clean cases (denominator 0).
    const run2 = makeReceipt('2', [
      caseResult('api-1', { clean: true, falseBlock: false }),
      caseResult('api-2', { clean: true, falseBlock: false }),
      caseResult('api-3', { clean: true, falseBlock: false }),
      caseResult('web-1', { clean: false }),
    ]);

    const report = disciplinePresetRates([batch(corpusA, assignments, run1, run2)]);
    expect(report.groups).toHaveLength(1);
    const [group] = report.groups;
    expect(group?.completedRuns).toBe(2);
    expect(group?.completedRunIds).toEqual([run1.runId, run2.runId]);
    // api: (1 + 0) / (1 + 3) = 0.25, NOT (1 + 0) / 2 = 0.5
    // web: (0 + 0) / (1 + 0) = 0
    expect(group?.disciplines).toEqual([
      { discipline: 'api', cleanCases: 4, falseBlocks: 1, falseBlockRate: 0.25 },
      { discipline: 'web', cleanCases: 1, falseBlocks: 0, falseBlockRate: 0 },
    ]);
    expect(group?.incompleteRuns).toEqual([]);
  });

  it('returns null when a discipline has an empty clean-case denominator', () => {
    const assignments = [
      { caseId: 'api-1', discipline: 'api' },
      { caseId: 'web-1', discipline: 'web' },
    ];
    const run = makeReceipt('3', [
      caseResult('api-1', { clean: false }),
      caseResult('web-1', { clean: false }),
    ]);

    const report = disciplinePresetRates([batch(corpusA, assignments, run)]);
    expect(report.groups[0]?.disciplines).toEqual([
      { discipline: 'api', cleanCases: 0, falseBlocks: 0, falseBlockRate: null },
      { discipline: 'web', cleanCases: 0, falseBlocks: 0, falseBlockRate: null },
    ]);
  });

  it('deduplicates a repeated receipt within a batch and across batches', () => {
    const assignments = [{ caseId: 'api-1', discipline: 'api' }];
    const run = makeReceipt('4', [caseResult('api-1', { clean: true, falseBlock: true })]);
    const replay = { ...run, replayed: true };

    const within = disciplinePresetRates([batch(corpusA, assignments, run, replay)]);
    const across = disciplinePresetRates([
      batch(corpusA, assignments, run),
      batch(corpusA, assignments, replay),
    ]);

    expect(within).toEqual(across);
    expect(within.groups[0]?.completedRuns).toBe(1);
    expect(within.groups[0]?.disciplines).toEqual([
      { discipline: 'api', cleanCases: 1, falseBlocks: 1, falseBlockRate: 1 },
    ]);
  });

  it('rejects conflicting run identities within a batch and across batches', () => {
    const assignments = [{ caseId: 'api-1', discipline: 'api' }];
    const original = makeReceipt('5', [caseResult('api-1', { clean: true, falseBlock: false })]);
    const conflicting = makeReceipt('5', [caseResult('api-1', { clean: true, falseBlock: true })]);

    expect(() =>
      disciplinePresetRates([batch(corpusA, assignments, original, conflicting)]),
    ).toThrow();
    expect(() =>
      disciplinePresetRates([
        batch(corpusA, assignments, original),
        batch(corpusA, assignments, conflicting),
      ]),
    ).toThrow();
  });

  it('does not count non-blocking advisory findings on clean cases as false blocks', () => {
    const assignments = [
      { caseId: 'api-clean-advisory', discipline: 'api' },
      { caseId: 'api-clean-blocking', discipline: 'api' },
    ];
    const run = makeReceipt('6', [
      caseResult('api-clean-advisory', { clean: true, falseBlock: false, advisoryFindings: 2 }),
      caseResult('api-clean-blocking', { clean: true, falseBlock: true, advisoryFindings: 1 }),
    ]);

    const report = disciplinePresetRates([batch(corpusA, assignments, run)]);
    expect(report.groups[0]?.disciplines).toEqual([
      { discipline: 'api', cleanCases: 2, falseBlocks: 1, falseBlockRate: 0.5 },
    ]);
  });

  it('produces identical output under swapped run and batch order', () => {
    const assignments = [
      { caseId: 'api-1', discipline: 'api' },
      { caseId: 'web-1', discipline: 'web' },
    ];
    const runA = makeReceipt('7', [
      caseResult('api-1', { clean: true, falseBlock: true }),
      caseResult('web-1', { clean: true, falseBlock: false }),
    ]);
    const runB = makeReceipt('8', [
      caseResult('api-1', { clean: true, falseBlock: false }),
      caseResult('web-1', { clean: true, falseBlock: false }),
    ]);
    const runC = makeReceipt(
      '9',
      [
        caseResult('api-1', { clean: true, falseBlock: false }),
        caseResult('web-1', { clean: true, falseBlock: true }),
      ],
      { corpusDigest: corpusB.digest },
    );

    const forward = disciplinePresetRates([
      batch(corpusA, assignments, runA, runB),
      batch(corpusB, assignments, runC),
    ]);
    const swapped = disciplinePresetRates([
      batch(corpusB, assignments, runC),
      batch(corpusA, assignments, runB, runA),
    ]);

    expect(forward).toEqual(swapped);
  });

  it('keeps two revisions sharing a preset name in separate groups', () => {
    const assignments = [{ caseId: 'api-1', discipline: 'api' }];
    const v1Config: RecordedConfiguration = {
      ...baseConfig,
      preset: 'standard',
      presetVersion: '1',
    };
    const v2Config: RecordedConfiguration = {
      ...baseConfig,
      preset: 'standard',
      presetVersion: '2',
    };
    const runV1 = makeReceipt('10', [caseResult('api-1', { clean: true, falseBlock: true })], {
      config: v1Config,
    });
    const runV2 = makeReceipt('11', [caseResult('api-1', { clean: true, falseBlock: false })], {
      config: v2Config,
    });

    const report = disciplinePresetRates([batch(corpusA, assignments, runV1, runV2)]);
    expect(report.groups).toHaveLength(2);
    expect(
      report.groups.map((group) => ({
        preset: group.group.preset,
        presetVersion: group.group.presetVersion,
        disciplines: group.disciplines,
      })),
    ).toEqual([
      {
        preset: 'standard',
        presetVersion: '1',
        disciplines: [{ discipline: 'api', cleanCases: 1, falseBlocks: 1, falseBlockRate: 1 }],
      },
      {
        preset: 'standard',
        presetVersion: '2',
        disciplines: [{ discipline: 'api', cleanCases: 1, falseBlocks: 0, falseBlockRate: 0 }],
      },
    ]);
  });

  it('keeps distinct corpus identities separate and preserves incomplete runs outside totals', () => {
    const assignments = [{ caseId: 'api-1', discipline: 'api' }];
    const completedA = makeReceipt(
      '12',
      [caseResult('api-1', { clean: true, falseBlock: false })],
      {
        corpusDigest: corpusA.digest,
      },
    );
    const incompleteA = makeReceipt(
      '13',
      [caseResult('api-1', { clean: true, falseBlock: true })],
      {
        complete: false,
        corpusDigest: corpusA.digest,
      },
    );
    const incompleteB = makeReceipt(
      '14',
      [caseResult('api-1', { clean: true, falseBlock: false })],
      {
        complete: false,
        corpusDigest: corpusB.digest,
      },
    );

    const report = disciplinePresetRates([
      batch(corpusA, assignments, completedA, incompleteA),
      batch(corpusB, assignments, incompleteB),
    ]);

    expect(report.groups).toHaveLength(2);
    expect(report.groups[0]).toEqual(
      expect.objectContaining({
        corpus: corpusA,
        completedRuns: 1,
        completedRunIds: [completedA.runId],
        disciplines: [{ discipline: 'api', cleanCases: 1, falseBlocks: 0, falseBlockRate: 0 }],
        incompleteRuns: [{ runId: incompleteA.runId, status: 'failed', configuration: baseConfig }],
      }),
    );
    expect(report.groups[1]).toEqual(
      expect.objectContaining({
        corpus: corpusB,
        completedRuns: 0,
        completedRunIds: [],
        disciplines: [],
        incompleteRuns: [{ runId: incompleteB.runId, status: 'failed', configuration: baseConfig }],
      }),
    );
  });

  it('rejects non-array input without returning partial output', () => {
    expect(() =>
      disciplinePresetRates(null as unknown as readonly DisciplineReceiptsInput[]),
    ).toThrow();
    expect(disciplinePresetRates([])).toEqual({ version: 1, groups: [] });
  });
});
