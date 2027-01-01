import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { mappedInlineCommentsReport } from '../src/mapped-inline-comments.js';
import { presetInlineCleanBreakdownReport } from '../src/preset-inline-clean-breakdown.js';
import { aggregateEvaluationScores } from '../src/scoring.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

const hash = (value: string) => evaluationDocumentDigest(value);

const configuration: Config = {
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

const caseResult = (
  caseId: string,
  options: { clean: boolean; inlineComments: number; falseBlock?: boolean },
): EvaluationCaseResult => {
  const truePositives = options.clean ? 0 : options.inlineComments;
  const falsePositives = options.clean ? options.inlineComments : 0;
  const falseNegatives = !options.clean && options.inlineComments === 0 ? 1 : 0;
  return {
    caseId,
    caseDigest: hash(caseId),
    headDigest: hash('head'),
    resultDigest: hash(`result-${caseId}`),
    status: 'completed',
    truePositives,
    falsePositives,
    falseNegatives,
    blockingTruePositives: truePositives,
    blockingFalsePositives: options.falseBlock ? 1 : 0,
    expectedFindings: truePositives + falseNegatives,
    actualFindings: truePositives + falsePositives,
    clean: options.clean,
    falseBlock: options.falseBlock ?? false,
    inlineComments: options.inlineComments,
    elapsedMs: 10,
    inputTokens: 2,
    outputTokens: 1,
  };
};

function receipt(
  id: number,
  results: readonly EvaluationCaseResult[],
  config = configuration,
  status: 'completed' | 'cancelled' | 'failed' = 'completed',
  replayed = false,
): EvaluationReceipt {
  const outcome = {
    status,
    metrics: status === 'completed' ? aggregateEvaluationScores(results) : null,
  } as const;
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
      results: [...results].sort((a, b) =>
        a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0,
      ),
    }),
    replayed,
  };
}

const evaluation = (r: EvaluationReceipt, c = configuration) => ({ receipt: r, configuration: c });

const mapping = (
  evaluationRunId: string,
  caseId: string,
  repository: string,
  pullRequestNumber: number,
  preset = configuration.preset,
) => ({ evaluationRunId, caseId, repository, pullRequestNumber, preset });

describe('preset inline clean breakdown', () => {
  it('classifies clean, seeded and mixed PRs once per run and reconciles with mappedInlineCommentsReport', () => {
    const run = receipt(1, [
      caseResult('clean-zero', { clean: true, inlineComments: 0 }),
      caseResult('clean-noisy', { clean: true, inlineComments: 2, falseBlock: true }),
      caseResult('seeded-a', { clean: false, inlineComments: 3 }),
      caseResult('seeded-b', { clean: false, inlineComments: 1 }),
      caseResult('mixed-clean', { clean: true, inlineComments: 1 }),
      caseResult('mixed-seeded', { clean: false, inlineComments: 4 }),
    ]);

    const input = {
      evaluations: [evaluation(run)],
      mappings: [
        mapping(run.runId, 'clean-zero', 'Example/Repo', 10),
        mapping(run.runId, 'clean-noisy', 'example/repo', 11),
        mapping(run.runId, 'seeded-a', 'example/repo', 12),
        mapping(run.runId, 'seeded-b', 'EXAMPLE/REPO ', 12),
        mapping(run.runId, 'mixed-clean', 'Example/Repo', 13),
        mapping(run.runId, 'mixed-seeded', ' example/repo', 13),
      ],
    };

    const base = mappedInlineCommentsReport(input);
    const report = presetInlineCleanBreakdownReport(input);

    expect(report.version).toBe(1);
    expect(report.groups).toHaveLength(1);
    const group = report.groups[0]!;
    const baseGroup = base.groups[0]!;

    expect(group.inlineCommentCoverage).toEqual(baseGroup.inlineCommentCoverage);
    expect(group.totalInlineComments).toBe(baseGroup.totalInlineComments);
    expect(group.inlineCommentsPerMappedPr).toBe(baseGroup.inlineCommentsPerMappedPr);
    expect(group.inlineCommentsPerMappedPrStatus).toBe('measured');
    expect(group.inlineCommentsByClassStatus).toBe('measured');
    expect(group.inlineCommentsByClass).toEqual({
      clean: {
        pullRequests: 2,
        totalInlineComments: 2,
        inlineCommentsPerPr: 1,
        status: 'measured',
      },
      seeded: {
        pullRequests: 1,
        totalInlineComments: 4,
        inlineCommentsPerPr: 4,
        status: 'measured',
      },
      mixed: {
        pullRequests: 1,
        totalInlineComments: 5,
        inlineCommentsPerPr: 5,
        status: 'measured',
      },
    });

    const classes = Object.values(group.inlineCommentsByClass!);
    const totalPrs = classes.reduce((sum, entry) => sum + entry.pullRequests, 0);
    const totalComments = classes.reduce((sum, entry) => sum + entry.totalInlineComments, 0);
    expect(totalPrs).toBe(baseGroup.inlineCommentCoverage.distinctPullRequests);
    expect(totalComments).toBe(baseGroup.totalInlineComments);
    expect(totalComments / totalPrs).toBe(baseGroup.inlineCommentsPerMappedPr);
  });

  it('handles zero-comment reviews for both clean and seeded classes and marks empty classes not_measured', () => {
    const run = receipt(1, [
      caseResult('clean-zero', { clean: true, inlineComments: 0 }),
      caseResult('seeded-zero', { clean: false, inlineComments: 0 }),
    ]);

    const input = {
      evaluations: [evaluation(run)],
      mappings: [
        mapping(run.runId, 'clean-zero', 'example/repo', 1),
        mapping(run.runId, 'seeded-zero', 'example/repo', 2),
      ],
    };

    const base = mappedInlineCommentsReport(input);
    const group = presetInlineCleanBreakdownReport(input).groups[0]!;

    expect(group.inlineCommentsPerMappedPr).toBe(0);
    expect(group.inlineCommentsByClassStatus).toBe('measured');
    expect(group.inlineCommentsByClass).toEqual({
      clean: {
        pullRequests: 1,
        totalInlineComments: 0,
        inlineCommentsPerPr: 0,
        status: 'measured',
      },
      seeded: {
        pullRequests: 1,
        totalInlineComments: 0,
        inlineCommentsPerPr: 0,
        status: 'measured',
      },
      mixed: {
        pullRequests: 0,
        totalInlineComments: 0,
        inlineCommentsPerPr: null,
        status: 'not_measured',
      },
    });
    expect(group.totalInlineComments).toBe(base.groups[0]!.totalInlineComments);
  });

  it('keeps two runs on the same PR separate and isolates pinned configurations', () => {
    const deep: Config = { ...configuration, preset: 'deep', presetVersion: '2' };
    const first = receipt(1, [caseResult('c1', { clean: true, inlineComments: 0 })]);
    const second = receipt(2, [caseResult('c2', { clean: false, inlineComments: 6 })]);
    const deepRun = receipt(3, [caseResult('d1', { clean: true, inlineComments: 3 })], deep);
    const cancelled = receipt(
      4,
      [caseResult('x1', { clean: false, inlineComments: 99 })],
      configuration,
      'cancelled',
    );

    const input = {
      evaluations: [
        evaluation(first),
        evaluation(receipt(1, first.results, configuration, 'completed', true)),
        evaluation(second),
        evaluation(deepRun, deep),
        evaluation(cancelled),
      ],
      mappings: [
        mapping(first.runId, 'c1', 'Example/Repo', 42),
        mapping(second.runId, 'c2', 'example/repo', 42),
        mapping(deepRun.runId, 'd1', 'example/repo', 42, deep.preset),
      ],
    };

    const base = mappedInlineCommentsReport(input);
    const report = presetInlineCleanBreakdownReport(input);

    expect(report.groups).toHaveLength(2);
    const standardGroup = report.groups.find((g) => g.configuration.preset === 'standard')!;
    const standardBase = base.groups.find((g) => g.configuration.preset === 'standard')!;
    expect(standardGroup.completedRuns).toBe(2);
    expect(standardGroup.incompleteRuns).toEqual([{ runId: cancelled.runId, status: 'cancelled' }]);
    expect(standardGroup.inlineCommentsByClass).toEqual({
      clean: {
        pullRequests: 1,
        totalInlineComments: 0,
        inlineCommentsPerPr: 0,
        status: 'measured',
      },
      seeded: {
        pullRequests: 1,
        totalInlineComments: 6,
        inlineCommentsPerPr: 6,
        status: 'measured',
      },
      mixed: {
        pullRequests: 0,
        totalInlineComments: 0,
        inlineCommentsPerPr: null,
        status: 'not_measured',
      },
    });
    expect(standardGroup.inlineCommentsPerMappedPr).toBe(standardBase.inlineCommentsPerMappedPr);
    expect(standardGroup.inlineCommentsPerMappedPr).toBe(3);

    const deepGroup = report.groups.find((g) => g.configuration.preset === 'deep')!;
    expect(deepGroup.inlineCommentsByClass).toEqual({
      clean: {
        pullRequests: 1,
        totalInlineComments: 3,
        inlineCommentsPerPr: 3,
        status: 'measured',
      },
      seeded: {
        pullRequests: 0,
        totalInlineComments: 0,
        inlineCommentsPerPr: null,
        status: 'not_measured',
      },
      mixed: {
        pullRequests: 0,
        totalInlineComments: 0,
        inlineCommentsPerPr: null,
        status: 'not_measured',
      },
    });
  });

  it('withholds class breakdown when coverage is incomplete', () => {
    const run = receipt(1, [
      caseResult('mapped', { clean: true, inlineComments: 1 }),
      caseResult('unmapped', { clean: false, inlineComments: 5 }),
    ]);

    const input = {
      evaluations: [evaluation(run)],
      mappings: [mapping(run.runId, 'mapped', 'example/repo', 7)],
    };

    const base = mappedInlineCommentsReport(input);
    const group = presetInlineCleanBreakdownReport(input).groups[0]!;

    expect(group.inlineCommentCoverage).toEqual(base.groups[0]!.inlineCommentCoverage);
    expect(group.inlineCommentCoverage).toEqual({
      completedCases: 2,
      mappedCases: 1,
      unmappedCases: 1,
      distinctPullRequests: 1,
      complete: false,
    });
    expect(group.totalInlineComments).toBe(6);
    expect(group.inlineCommentsPerMappedPr).toBeNull();
    expect(group.inlineCommentsPerMappedPrStatus).toBe('not_measured');
    expect(group.inlineCommentsByClass).toBeNull();
    expect(group.inlineCommentsByClassStatus).toBe('not_measured');
  });

  it('rejects conflicting mappings, duplicate conflicting receipts and invalid inputs', () => {
    const run = receipt(1, [caseResult('a', { clean: true, inlineComments: 1 })]);
    const validMapping = mapping(run.runId, 'a', 'example/repo', 10);

    // Conflicting mapping for the same (runId, caseId) pointing to a different PR
    expect(() =>
      presetInlineCleanBreakdownReport({
        evaluations: [evaluation(run)],
        mappings: [validMapping, mapping(run.runId, 'a', 'example/repo', 11)],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');

    // Preset mismatch
    expect(() =>
      presetInlineCleanBreakdownReport({
        evaluations: [evaluation(run)],
        mappings: [mapping(run.runId, 'a', 'example/repo', 10, 'deep')],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');

    // Conflicting receipts for the same runId
    const conflictingRun = receipt(1, [caseResult('a', { clean: false, inlineComments: 2 })]);
    expect(() =>
      presetInlineCleanBreakdownReport({
        evaluations: [evaluation(run), evaluation(conflictingRun)],
        mappings: [validMapping],
      }),
    ).toThrow('Conflicting receipts');

    // Mapping for a cancelled run
    const cancelled = receipt(
      2,
      [caseResult('b', { clean: true, inlineComments: 0 })],
      configuration,
      'cancelled',
    );
    expect(() =>
      presetInlineCleanBreakdownReport({
        evaluations: [evaluation(cancelled)],
        mappings: [mapping(cancelled.runId, 'b', 'example/repo', 12)],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');

    // Proxy and accessor inputs
    expect(() =>
      presetInlineCleanBreakdownReport(
        new Proxy({ evaluations: [evaluation(run)], mappings: [validMapping] }, {}),
      ),
    ).toThrow('Invalid mapped inline comments input');

    const accessorInput = {} as Parameters<typeof presetInlineCleanBreakdownReport>[0];
    Object.defineProperty(accessorInput, 'evaluations', {
      enumerable: true,
      get() {
        return [evaluation(run)];
      },
    });
    Object.defineProperty(accessorInput, 'mappings', {
      enumerable: true,
      value: [validMapping],
    });
    expect(() => presetInlineCleanBreakdownReport(accessorInput)).toThrow(
      'Invalid mapped inline comments input',
    );
  });
});
