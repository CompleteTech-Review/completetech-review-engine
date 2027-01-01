import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import {
  cleanCaseRepeatability,
  type CleanCaseRepeatabilityInput,
} from '../src/clean-case-repeatability.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

const digest = (value: unknown) => evaluationDocumentDigest(value);
const corpus = { id: 'repeatability-corpus', revision: 'v1', digest: digest('corpus-v1') };

const baseConfig: RecordedConfiguration = {
  mode: 'recorded-reference-v1',
  agent: 'reviewer',
  agentVersion: '1.0.0',
  preset: 'standard',
  presetVersion: '1',
  model: 'model-a',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};

function caseResult(caseId: string, clean = true, falseBlock = false): EvaluationCaseResult {
  const truePositives = clean ? 0 : 1;
  const falsePositives = clean && falseBlock ? 1 : 0;
  return {
    caseId,
    caseDigest: digest(caseId),
    headDigest: digest('head'),
    resultDigest: digest(`${caseId}-${clean}-${falseBlock}`),
    status: 'completed',
    truePositives,
    falsePositives,
    falseNegatives: 0,
    blockingTruePositives: truePositives,
    blockingFalsePositives: falsePositives,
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

function receipt(
  id: string,
  results: EvaluationCaseResult[],
  options: {
    status?: 'completed' | 'failed' | 'cancelled' | 'timed_out' | 'incomplete';
    config?: RecordedConfiguration;
    corpusDigest?: string;
    replayed?: boolean;
  } = {},
): EvaluationReceipt {
  const config = options.config ?? baseConfig;
  const status = options.status ?? 'completed';
  const ordered = [...results].sort((a, b) => a.caseId.localeCompare(b.caseId));
  const outcome = {
    status,
    metrics: status === 'completed' ? aggregateEvaluationScores(ordered) : null,
  };
  return {
    runId: `00000000-0000-4000-8000-${id.padStart(12, '0')}`,
    corpusDigest: options.corpusDigest ?? corpus.digest,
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

function makeInput(
  assignments: readonly { caseId: string; discipline: string }[],
  runs: readonly EvaluationReceipt[],
): CleanCaseRepeatabilityInput {
  return {
    corpus,
    assignments,
    runs: runs.map((r) => ({
      receipt: r,
      configuration: r.configuration as RecordedConfiguration,
    })),
  };
}

describe('cleanCaseRepeatability', () => {
  it('distinguishes repeated failures on one case from distributed failures with equal aggregate false-block rates', () => {
    const assignments = [
      { caseId: 'api-1', discipline: 'api' },
      { caseId: 'api-2', discipline: 'api' },
    ];

    // Repeated: api-1 false-blocks in both runs (2 / 4 = 0.5).
    const repeated = cleanCaseRepeatability(
      makeInput(assignments, [
        receipt('1', [caseResult('api-1', true, true), caseResult('api-2', true, false)]),
        receipt('2', [caseResult('api-1', true, true), caseResult('api-2', true, false)]),
      ]),
    );

    // Distributed: api-1 false-blocks in run 1, api-2 in run 2 (2 / 4 = 0.5).
    const distributed = cleanCaseRepeatability(
      makeInput(assignments, [
        receipt('3', [caseResult('api-1', true, true), caseResult('api-2', true, false)]),
        receipt('4', [caseResult('api-1', true, false), caseResult('api-2', true, true)]),
      ]),
    );

    const repeatedDiscipline = repeated.groups[0]!.disciplines[0]!;
    const distributedDiscipline = distributed.groups[0]!.disciplines[0]!;

    expect(repeatedDiscipline.falseBlockRate).toBe(0.5);
    expect(distributedDiscipline.falseBlockRate).toBe(0.5);
    expect(repeatedDiscipline.cleanObservations).toBe(4);
    expect(distributedDiscipline.cleanObservations).toBe(4);
    expect(repeatedDiscipline.falseBlocks).toBe(2);
    expect(distributedDiscipline.falseBlocks).toBe(2);

    expect(repeatedDiscipline.affectedCleanCases).toBe(1);
    expect(repeatedDiscipline.repeatedlyBlockedCleanCases).toBe(1);
    expect(repeatedDiscipline.cases).toEqual([
      {
        caseId: 'api-1',
        distinctRuns: 2,
        cleanObservations: 2,
        falseBlocks: 2,
        falseBlockRate: 1,
      },
      {
        caseId: 'api-2',
        distinctRuns: 2,
        cleanObservations: 2,
        falseBlocks: 0,
        falseBlockRate: 0,
      },
    ]);

    expect(distributedDiscipline.affectedCleanCases).toBe(2);
    expect(distributedDiscipline.repeatedlyBlockedCleanCases).toBe(0);
    expect(distributedDiscipline.cases).toEqual([
      {
        caseId: 'api-1',
        distinctRuns: 2,
        cleanObservations: 2,
        falseBlocks: 1,
        falseBlockRate: 0.5,
      },
      {
        caseId: 'api-2',
        distinctRuns: 2,
        cleanObservations: 2,
        falseBlocks: 1,
        falseBlockRate: 0.5,
      },
    ]);
  });

  it('reconciles summed case observations and false blocks with discipline totals across disciplines', () => {
    const assignments = [
      { caseId: 'api-clean', discipline: 'api' },
      { caseId: 'api-dirty', discipline: 'api' },
      { caseId: 'web-clean-1', discipline: 'web' },
      { caseId: 'web-clean-2', discipline: 'web' },
    ];
    const report = cleanCaseRepeatability(
      makeInput(assignments, [
        receipt('10', [
          caseResult('api-clean', true, true),
          caseResult('api-dirty', false, false),
          caseResult('web-clean-1', true, false),
          caseResult('web-clean-2', true, true),
        ]),
        receipt('11', [
          caseResult('api-clean', true, false),
          caseResult('api-dirty', false, false),
          caseResult('web-clean-1', true, false),
          caseResult('web-clean-2', true, true),
        ]),
      ]),
    );

    expect(report.corpus).toEqual(corpus);
    expect(report.groups).toHaveLength(1);
    const group = report.groups[0]!;
    expect(group.completedRuns).toBe(2);
    expect(group.disciplines).toHaveLength(2);

    for (const discipline of group.disciplines) {
      const summedObservations = discipline.cases.reduce((n, c) => n + c.cleanObservations, 0);
      const summedFalseBlocks = discipline.cases.reduce((n, c) => n + c.falseBlocks, 0);
      expect(summedObservations).toBe(discipline.cleanObservations);
      expect(summedFalseBlocks).toBe(discipline.falseBlocks);
    }

    const api = group.disciplines.find((d) => d.discipline === 'api')!;
    const web = group.disciplines.find((d) => d.discipline === 'web')!;
    expect(api.cleanObservations).toBe(2);
    expect(api.falseBlocks).toBe(1);
    expect(api.cases).toHaveLength(1);
    expect(web.cleanObservations).toBe(4);
    expect(web.falseBlocks).toBe(2);
    expect(web.repeatedlyBlockedCleanCases).toBe(1);
  });

  it('deduplicates exact duplicate deliveries regardless of order', () => {
    const assignments = [{ caseId: 'api-clean', discipline: 'api' }];
    const run = receipt('20', [caseResult('api-clean', true, true)]);
    const replayed = { ...run, replayed: true };

    const forward = cleanCaseRepeatability(makeInput(assignments, [run, replayed]));
    const reverse = cleanCaseRepeatability(makeInput(assignments, [replayed, run]));

    expect(forward).toEqual(reverse);
    const api = forward.groups[0]!.disciplines[0]!;
    expect(api.completedRuns).toBe(1);
    expect(api.cleanObservations).toBe(1);
    expect(api.falseBlocks).toBe(1);
    expect(api.cases[0]).toEqual({
      caseId: 'api-clean',
      distinctRuns: 1,
      cleanObservations: 1,
      falseBlocks: 1,
      falseBlockRate: 1,
    });
  });

  it('rejects conflicting duplicate deliveries for the same run ID', () => {
    const assignments = [{ caseId: 'api-clean', discipline: 'api' }];
    expect(() =>
      cleanCaseRepeatability(
        makeInput(assignments, [
          receipt('21', [caseResult('api-clean', true, false)]),
          receipt('21', [caseResult('api-clean', true, true)]),
        ]),
      ),
    ).toThrow();
  });

  it('rejects contradictory clean labels for the same case ID across runs', () => {
    const assignments = [{ caseId: 'api-case', discipline: 'api' }];
    expect(() =>
      cleanCaseRepeatability(
        makeInput(assignments, [
          receipt('30', [caseResult('api-case', true, false)]),
          receipt('31', [caseResult('api-case', false, false)]),
        ]),
      ),
    ).toThrow('Contradictory clean label');
  });

  it('represents an empty clean-case denominator with null falseBlockRate', () => {
    const assignments = [
      { caseId: 'api-dirty', discipline: 'api' },
      { caseId: 'web-dirty', discipline: 'web' },
    ];
    const report = cleanCaseRepeatability(
      makeInput(assignments, [
        receipt('40', [caseResult('api-dirty', false), caseResult('web-dirty', false)]),
      ]),
    );

    const group = report.groups[0]!;
    expect(group.completedRuns).toBe(1);
    for (const discipline of group.disciplines) {
      expect(discipline.cleanObservations).toBe(0);
      expect(discipline.falseBlocks).toBe(0);
      expect(discipline.falseBlockRate).toBeNull();
      expect(discipline.affectedCleanCases).toBe(0);
      expect(discipline.repeatedlyBlockedCleanCases).toBe(0);
      expect(discipline.cases).toEqual([]);
    }
  });

  it('isolates changed model versions into separate groups', () => {
    const assignments = [{ caseId: 'api-clean', discipline: 'api' }];
    const modelV2: RecordedConfiguration = { ...baseConfig, modelVersion: '2' };
    const report = cleanCaseRepeatability(
      makeInput(assignments, [
        receipt('50', [caseResult('api-clean', true, true)], { config: baseConfig }),
        receipt('51', [caseResult('api-clean', true, false)], { config: modelV2 }),
      ]),
    );

    expect(report.groups).toHaveLength(2);
    const v1Group = report.groups.find((g) => g.modelVersion === '1')!;
    const v2Group = report.groups.find((g) => g.modelVersion === '2')!;

    expect(v1Group.corpus).toEqual(corpus);
    expect(v1Group.agent).toBe('reviewer');
    expect(v1Group.agentVersion).toBe('1.0.0');
    expect(v1Group.preset).toBe('standard');
    expect(v1Group.presetVersion).toBe('1');
    expect(v1Group.model).toBe('model-a');
    expect(v1Group.disciplines[0]!.falseBlocks).toBe(1);
    expect(v1Group.disciplines[0]!.falseBlockRate).toBe(1);

    expect(v2Group.modelVersion).toBe('2');
    expect(v2Group.disciplines[0]!.falseBlocks).toBe(0);
    expect(v2Group.disciplines[0]!.falseBlockRate).toBe(0);
  });

  it('preserves incomplete runs separately without affecting clean-case observations', () => {
    const assignments = [{ caseId: 'api-clean', discipline: 'api' }];
    const completed = receipt('60', [caseResult('api-clean', true, false)]);
    const failed = receipt('61', [caseResult('api-clean', true, true)], { status: 'failed' });
    const timedOut = receipt('62', [], { status: 'timed_out' });

    const report = cleanCaseRepeatability(makeInput(assignments, [completed, failed, timedOut]));

    expect(report.incompleteRuns).toEqual([
      { runId: failed.runId, status: 'failed', configuration: baseConfig },
      { runId: timedOut.runId, status: 'timed_out', configuration: baseConfig },
    ]);
    const group = report.groups[0]!;
    expect(group.completedRuns).toBe(1);
    expect(group.incompleteRuns).toEqual([
      { runId: failed.runId, status: 'failed' },
      { runId: timedOut.runId, status: 'timed_out' },
    ]);
    expect(group.disciplines[0]!.cleanObservations).toBe(1);
    expect(group.disciplines[0]!.falseBlocks).toBe(0);
  });

  it('keeps an incomplete-only group with no discipline rows', () => {
    const assignments = [{ caseId: 'api-clean', discipline: 'api' }];
    const failed = receipt('70', [], { status: 'cancelled' });

    const report = cleanCaseRepeatability(makeInput(assignments, [failed]));

    expect(report.groups).toHaveLength(1);
    expect(report.groups[0]!.completedRuns).toBe(0);
    expect(report.groups[0]!.disciplines).toEqual([]);
    expect(report.groups[0]!.incompleteRuns).toEqual([
      { runId: failed.runId, status: 'cancelled' },
    ]);
    expect(report.incompleteRuns).toEqual([
      { runId: failed.runId, status: 'cancelled', configuration: baseConfig },
    ]);
  });

  it('handles empty runs list cleanly', () => {
    const assignments = [{ caseId: 'api-clean', discipline: 'api' }];
    const report = cleanCaseRepeatability(makeInput(assignments, []));

    expect(report).toEqual({
      version: 1,
      corpus,
      groups: [],
      incompleteRuns: [],
    });
  });
});
