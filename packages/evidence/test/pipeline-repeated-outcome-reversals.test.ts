import { describe, expect, it } from 'vitest';
import {
  PIPELINE_RUN_HISTORY_MAX_RECORDS,
  PIPELINE_RUN_HISTORY_MAX_WORKFLOWS,
  projectPipelineRunHistory,
  type PipelineRunHistoryProjection,
  type PipelineRunHistoryRecord,
  type PipelineRunScope,
} from '../src/pipeline-run-history.js';
import {
  PipelineRepeatedOutcomeReversalError,
  analyzePipelineRepeatedOutcomeReversals,
} from '../src/pipeline-repeated-outcome-reversals.js';

const SCOPE: PipelineRunScope = {
  repositoryId: 42,
  headSha: 'a'.repeat(40),
};

const WORKFLOW_CI = '.github/workflows/ci.yml';
const WORKFLOW_DEPLOY = '.github/workflows/deploy.yml';

function makeRecord(overrides: Partial<PipelineRunHistoryRecord> = {}): PipelineRunHistoryRecord {
  return {
    repositoryId: SCOPE.repositoryId,
    headSha: SCOPE.headSha,
    workflowId: WORKFLOW_CI,
    runId: 1001,
    attempt: 1,
    status: 'completed',
    conclusion: 'success',
    ...overrides,
  };
}

function project(
  records: readonly PipelineRunHistoryRecord[],
  options: { workflowIds?: readonly string[]; truncated?: boolean } = {},
): PipelineRunHistoryProjection {
  return projectPipelineRunHistory({
    scope: SCOPE,
    workflowIds: options.workflowIds ?? [WORKFLOW_CI],
    records,
    ...(options.truncated !== undefined ? { truncated: options.truncated } : {}),
  });
}

describe('analyzePipelineRepeatedOutcomeReversals', () => {
  it('detects failure-success-failure reversals with exact transition attempts', () => {
    const history = project([
      makeRecord({ attempt: 1, status: 'completed', conclusion: 'failure' }),
      makeRecord({ attempt: 2, status: 'completed', conclusion: 'success' }),
      makeRecord({ attempt: 3, status: 'completed', conclusion: 'failure' }),
    ]);

    const report = analyzePipelineRepeatedOutcomeReversals(history);

    expect(report.status).toBe('complete');
    expect(report.truncated).toBe(false);
    expect(report.reversalCount).toBe(1);
    expect(report.directionChangeCount).toBe(2);
    expect(report.reversals).toEqual([
      {
        workflowId: WORKFLOW_CI,
        runId: 1001,
        firstTransition: {
          fromAttempt: 1,
          toAttempt: 2,
          fromConclusion: 'failure',
          toConclusion: 'success',
          direction: 'failure_to_success',
        },
        secondTransition: {
          fromAttempt: 2,
          toAttempt: 3,
          fromConclusion: 'success',
          toConclusion: 'failure',
          direction: 'success_to_failure',
        },
      },
    ]);
    expect(report.runs).toEqual([
      {
        workflowId: WORKFLOW_CI,
        runId: 1001,
        state: 'completed',
        conclusion: 'failure',
        reversalCount: 1,
        directionChangeCount: 2,
        reversals: report.reversals,
      },
    ]);
    expect(Object.isFrozen(report)).toBe(true);
    expect(Object.isFrozen(report.reversals)).toBe(true);
    expect(Object.isFrozen(report.reversals[0])).toBe(true);
    expect(Object.isFrozen(report.reversals[0]!.firstTransition)).toBe(true);
    expect(Object.isFrozen(report.reversals[0]!.secondTransition)).toBe(true);
    expect(Object.isFrozen(report.runs)).toBe(true);
    expect(Object.isFrozen(report.runs[0])).toBe(true);
  });

  it('detects success-failure-success reversals and preserves the final conclusion', () => {
    const history = project([
      makeRecord({ attempt: 1, status: 'completed', conclusion: 'success' }),
      makeRecord({ attempt: 2, status: 'completed', conclusion: 'failure' }),
      makeRecord({ attempt: 3, status: 'completed', conclusion: 'success' }),
    ]);

    const report = analyzePipelineRepeatedOutcomeReversals(history);

    expect(report.reversalCount).toBe(1);
    expect(report.directionChangeCount).toBe(2);
    expect(report.reversals).toEqual([
      {
        workflowId: WORKFLOW_CI,
        runId: 1001,
        firstTransition: {
          fromAttempt: 1,
          toAttempt: 2,
          fromConclusion: 'success',
          toConclusion: 'failure',
          direction: 'success_to_failure',
        },
        secondTransition: {
          fromAttempt: 2,
          toAttempt: 3,
          fromConclusion: 'failure',
          toConclusion: 'success',
          direction: 'failure_to_success',
        },
      },
    ]);
    expect(report.runs[0]!.state).toBe('completed');
    expect(report.runs[0]!.conclusion).toBe('success');
  });

  it('counts multiple consecutive reversals in a longer alternating run', () => {
    const history = project([
      makeRecord({ attempt: 1, status: 'completed', conclusion: 'failure' }),
      makeRecord({ attempt: 2, status: 'completed', conclusion: 'success' }),
      makeRecord({ attempt: 3, status: 'completed', conclusion: 'failure' }),
      makeRecord({ attempt: 4, status: 'completed', conclusion: 'success' }),
    ]);

    const report = analyzePipelineRepeatedOutcomeReversals(history);

    expect(report.reversalCount).toBe(2);
    expect(report.directionChangeCount).toBe(3);
    expect(report.reversals).toHaveLength(2);
    expect(report.reversals[0]!.firstTransition.fromAttempt).toBe(1);
    expect(report.reversals[0]!.secondTransition.toAttempt).toBe(3);
    expect(report.reversals[1]!.firstTransition.fromAttempt).toBe(2);
    expect(report.reversals[1]!.secondTransition.toAttempt).toBe(4);
    expect(report.runs[0]!.conclusion).toBe('success');
  });

  it('does not report a reversal for a single recovery', () => {
    const history = project([
      makeRecord({ attempt: 1, status: 'completed', conclusion: 'failure' }),
      makeRecord({ attempt: 2, status: 'completed', conclusion: 'success' }),
    ]);

    const report = analyzePipelineRepeatedOutcomeReversals(history);

    expect(report.reversalCount).toBe(0);
    expect(report.directionChangeCount).toBe(1);
    expect(report.reversals).toEqual([]);
    expect(report.runs[0]!.conclusion).toBe('success');
  });

  it('ignores repeated equal results when counting direction changes', () => {
    const allFailure = analyzePipelineRepeatedOutcomeReversals(
      project([
        makeRecord({ attempt: 1, conclusion: 'failure' }),
        makeRecord({ attempt: 2, conclusion: 'failure' }),
        makeRecord({ attempt: 3, conclusion: 'failure' }),
      ]),
    );
    expect(allFailure.reversalCount).toBe(0);
    expect(allFailure.directionChangeCount).toBe(0);

    const repeatedRecovery = analyzePipelineRepeatedOutcomeReversals(
      project([
        makeRecord({ attempt: 1, conclusion: 'failure' }),
        makeRecord({ attempt: 2, conclusion: 'failure' }),
        makeRecord({ attempt: 3, conclusion: 'success' }),
        makeRecord({ attempt: 4, conclusion: 'success' }),
      ]),
    );
    expect(repeatedRecovery.reversalCount).toBe(0);
    expect(repeatedRecovery.directionChangeCount).toBe(1);

    const plateauThenReversal = analyzePipelineRepeatedOutcomeReversals(
      project([
        makeRecord({ attempt: 1, conclusion: 'failure' }),
        makeRecord({ attempt: 2, conclusion: 'success' }),
        makeRecord({ attempt: 3, conclusion: 'success' }),
        makeRecord({ attempt: 4, conclusion: 'failure' }),
      ]),
    );
    expect(plateauThenReversal.reversalCount).toBe(1);
    expect(plateauThenReversal.directionChangeCount).toBe(2);
    expect(plateauThenReversal.reversals).toEqual([
      {
        workflowId: WORKFLOW_CI,
        runId: 1001,
        firstTransition: {
          fromAttempt: 1,
          toAttempt: 2,
          fromConclusion: 'failure',
          toConclusion: 'success',
          direction: 'failure_to_success',
        },
        secondTransition: {
          fromAttempt: 3,
          toAttempt: 4,
          fromConclusion: 'success',
          toConclusion: 'failure',
          direction: 'success_to_failure',
        },
      },
    ]);
  });

  it('breaks sequences on pending, skipped, cancelled, and other non-explicit attempts', () => {
    const breakers: Array<Pick<PipelineRunHistoryRecord, 'status' | 'conclusion'>> = [
      { status: 'pending', conclusion: null },
      { status: 'in_progress', conclusion: null },
      { status: 'queued', conclusion: null },
      { status: 'completed', conclusion: 'skipped' },
      { status: 'completed', conclusion: 'cancelled' },
      { status: 'completed', conclusion: 'timed_out' },
      { status: 'completed', conclusion: 'neutral' },
      { status: 'completed', conclusion: 'action_required' },
      { status: 'completed', conclusion: 'stale' },
      { status: 'completed', conclusion: 'startup_failure' },
    ];

    for (const breaker of breakers) {
      const history = project([
        makeRecord({ attempt: 1, status: 'completed', conclusion: 'failure' }),
        makeRecord({ attempt: 2, status: 'completed', conclusion: 'success' }),
        makeRecord({ attempt: 3, ...breaker }),
        makeRecord({ attempt: 4, status: 'completed', conclusion: 'failure' }),
      ]);

      const report = analyzePipelineRepeatedOutcomeReversals(history);
      expect(report.reversalCount).toBe(0);
      expect(report.directionChangeCount).toBe(1);
      expect(report.reversals).toEqual([]);
      expect(report.runs[0]!.conclusion).toBe('failure');
    }
  });

  it('does not connect sequences across missing attempt numbers', () => {
    const history = project([
      makeRecord({ attempt: 1, conclusion: 'failure' }),
      makeRecord({ attempt: 2, conclusion: 'success' }),
      makeRecord({ attempt: 4, conclusion: 'failure' }),
    ]);

    const report = analyzePipelineRepeatedOutcomeReversals(history);
    expect(report.reversalCount).toBe(0);
    expect(report.directionChangeCount).toBe(1);
    expect(report.reversals).toEqual([]);

    const missingMiddle = analyzePipelineRepeatedOutcomeReversals(
      project([
        makeRecord({ attempt: 1, conclusion: 'failure' }),
        makeRecord({ attempt: 3, conclusion: 'success' }),
        makeRecord({ attempt: 5, conclusion: 'failure' }),
      ]),
    );
    expect(missingMiddle.reversalCount).toBe(0);
    expect(missingMiddle.directionChangeCount).toBe(0);
  });

  it('suppresses reversal detection when the history inventory is truncated', () => {
    const history = project(
      [
        makeRecord({ attempt: 1, conclusion: 'failure' }),
        makeRecord({ attempt: 2, conclusion: 'success' }),
        makeRecord({ attempt: 3, conclusion: 'failure' }),
      ],
      { truncated: true },
    );

    const report = analyzePipelineRepeatedOutcomeReversals(history);

    expect(report.status).toBe('incomplete');
    expect(report.truncated).toBe(true);
    expect(report.reversalCount).toBe(0);
    expect(report.directionChangeCount).toBe(0);
    expect(report.reversals).toEqual([]);
    expect(report.runs[0]!.conclusion).toBe('failure');
  });

  it('tracks interleaved runs across workflows independently', () => {
    const history = project(
      [
        makeRecord({ workflowId: WORKFLOW_CI, runId: 1001, attempt: 1, conclusion: 'failure' }),
        makeRecord({ workflowId: WORKFLOW_DEPLOY, runId: 2001, attempt: 1, conclusion: 'failure' }),
        makeRecord({ workflowId: WORKFLOW_CI, runId: 1002, attempt: 1, conclusion: 'success' }),
        makeRecord({ workflowId: WORKFLOW_CI, runId: 1001, attempt: 3, conclusion: 'failure' }),
        makeRecord({ workflowId: WORKFLOW_DEPLOY, runId: 2001, attempt: 2, conclusion: 'success' }),
        makeRecord({ workflowId: WORKFLOW_CI, runId: 1002, attempt: 2, conclusion: 'failure' }),
        makeRecord({ workflowId: WORKFLOW_CI, runId: 1001, attempt: 2, conclusion: 'success' }),
        makeRecord({ workflowId: WORKFLOW_CI, runId: 1002, attempt: 3, conclusion: 'success' }),
      ],
      { workflowIds: [WORKFLOW_CI, WORKFLOW_DEPLOY] },
    );

    const report = analyzePipelineRepeatedOutcomeReversals(history);

    expect(report.status).toBe('complete');
    expect(report.reversalCount).toBe(2);
    expect(report.reversals.map((entry) => [entry.workflowId, entry.runId])).toEqual([
      [WORKFLOW_CI, 1001],
      [WORKFLOW_CI, 1002],
    ]);
    expect(report.runs.find((run) => run.runId === 2001)).toEqual({
      workflowId: WORKFLOW_DEPLOY,
      runId: 2001,
      state: 'completed',
      conclusion: 'success',
      reversalCount: 0,
      directionChangeCount: 1,
      reversals: [],
    });
  });

  it('handles duplicate records deduplicated through the history projector', () => {
    const history = project([
      makeRecord({ attempt: 1, conclusion: 'failure' }),
      makeRecord({ attempt: 1, conclusion: 'failure' }),
      makeRecord({ attempt: 2, conclusion: 'success' }),
      makeRecord({ attempt: 2, conclusion: 'success' }),
      makeRecord({ attempt: 3, conclusion: 'failure' }),
      makeRecord({ attempt: 3, conclusion: 'failure' }),
    ]);

    expect(history.deduplicatedCount).toBe(3);

    const report = analyzePipelineRepeatedOutcomeReversals(history);
    expect(report.reversalCount).toBe(1);
    expect(report.directionChangeCount).toBe(2);
    expect(report.reversals).toHaveLength(1);
  });

  it('keeps final state pending when a trailing rerun is unfinished', () => {
    const history = project([
      makeRecord({ attempt: 1, status: 'completed', conclusion: 'failure' }),
      makeRecord({ attempt: 2, status: 'completed', conclusion: 'success' }),
      makeRecord({ attempt: 3, status: 'completed', conclusion: 'failure' }),
      makeRecord({ attempt: 4, status: 'in_progress', conclusion: null }),
    ]);

    const report = analyzePipelineRepeatedOutcomeReversals(history);

    expect(report.reversalCount).toBe(1);
    expect(report.runs[0]!.state).toBe('pending');
    expect(report.runs[0]!.conclusion).toBeNull();
  });

  it('analyzes populated workflows even when another expected workflow has no runs', () => {
    const history = project(
      [
        makeRecord({ workflowId: WORKFLOW_CI, attempt: 1, conclusion: 'failure' }),
        makeRecord({ workflowId: WORKFLOW_CI, attempt: 2, conclusion: 'success' }),
        makeRecord({ workflowId: WORKFLOW_CI, attempt: 3, conclusion: 'failure' }),
      ],
      { workflowIds: [WORKFLOW_CI, WORKFLOW_DEPLOY] },
    );

    expect(history.status).toBe('incomplete');
    expect(history.truncated).toBe(false);

    const report = analyzePipelineRepeatedOutcomeReversals(history);
    expect(report.status).toBe('complete');
    expect(report.truncated).toBe(false);
    expect(report.reversalCount).toBe(1);
  });

  it('enforces workflow and attempt bounds and rejects malformed projections', () => {
    expect(() =>
      analyzePipelineRepeatedOutcomeReversals(null as unknown as PipelineRunHistoryProjection),
    ).toThrowError(new PipelineRepeatedOutcomeReversalError('invalid_input'));

    const tooManyWorkflows: PipelineRunHistoryProjection = {
      status: 'missing',
      scope: SCOPE,
      truncated: false,
      workflows: Array.from({ length: PIPELINE_RUN_HISTORY_MAX_WORKFLOWS + 1 }, (_, index) => ({
        workflowId: `.github/workflows/w${index}.yml`,
        status: 'missing',
        runs: [],
      })),
      deduplicatedCount: 0,
      ignoredOtherHeadCount: 0,
      ignoredUnrelatedWorkflowCount: 0,
    };
    expect(() => analyzePipelineRepeatedOutcomeReversals(tooManyWorkflows)).toThrowError(
      new PipelineRepeatedOutcomeReversalError('size_limit'),
    );

    const tooManyAttempts: PipelineRunHistoryProjection = {
      status: 'completed',
      scope: SCOPE,
      truncated: false,
      workflows: [
        {
          workflowId: WORKFLOW_CI,
          status: 'completed',
          runs: [
            {
              workflowId: WORKFLOW_CI,
              runId: 1,
              state: 'completed',
              conclusion: 'success',
              latestAttempt: {
                attempt: PIPELINE_RUN_HISTORY_MAX_RECORDS + 1,
                status: 'completed',
                conclusion: 'success',
              },
              attempts: Array.from({ length: PIPELINE_RUN_HISTORY_MAX_RECORDS + 1 }, (_, i) => ({
                attempt: i + 1,
                status: 'completed' as const,
                conclusion: 'success' as const,
              })),
            },
          ],
        },
      ],
      deduplicatedCount: 0,
      ignoredOtherHeadCount: 0,
      ignoredUnrelatedWorkflowCount: 0,
    };
    expect(() => analyzePipelineRepeatedOutcomeReversals(tooManyAttempts)).toThrowError(
      new PipelineRepeatedOutcomeReversalError('size_limit'),
    );

    const duplicateAttempts: PipelineRunHistoryProjection = {
      status: 'completed',
      scope: SCOPE,
      truncated: false,
      workflows: [
        {
          workflowId: WORKFLOW_CI,
          status: 'completed',
          runs: [
            {
              workflowId: WORKFLOW_CI,
              runId: 1,
              state: 'completed',
              conclusion: 'failure',
              latestAttempt: { attempt: 1, status: 'completed', conclusion: 'failure' },
              attempts: [
                { attempt: 1, status: 'completed', conclusion: 'failure' },
                { attempt: 1, status: 'completed', conclusion: 'failure' },
              ],
            },
          ],
        },
      ],
      deduplicatedCount: 0,
      ignoredOtherHeadCount: 0,
      ignoredUnrelatedWorkflowCount: 0,
    };
    expect(() => analyzePipelineRepeatedOutcomeReversals(duplicateAttempts)).toThrowError(
      new PipelineRepeatedOutcomeReversalError('invalid_input'),
    );
  });
});
