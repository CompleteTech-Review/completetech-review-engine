import { describe, expect, it } from 'vitest';
import {
  PipelineRunHistoryError,
  type PipelineRunHistoryRecord,
  type PipelineRunScope,
} from '../src/pipeline-run-history.js';
import { projectPipelineWorkflowOutcomeDelta } from '../src/pipeline-workflow-outcome-delta.js';

const REPOSITORY_ID = 42;
const BASELINE_HEAD = 'a'.repeat(40);
const CURRENT_HEAD = 'b'.repeat(40);
const STALE_HEAD = 'c'.repeat(40);

const BASELINE_SCOPE: PipelineRunScope = {
  repositoryId: REPOSITORY_ID,
  headSha: BASELINE_HEAD,
};

const CURRENT_SCOPE: PipelineRunScope = {
  repositoryId: REPOSITORY_ID,
  headSha: CURRENT_HEAD,
};

const CI_WORKFLOW = '.github/workflows/ci.yml';
const SECURITY_WORKFLOW = '.github/workflows/security.yml';

function makeRecord(
  scope: PipelineRunScope,
  overrides: Partial<PipelineRunHistoryRecord> = {},
): PipelineRunHistoryRecord {
  return {
    repositoryId: scope.repositoryId,
    headSha: scope.headSha,
    workflowId: CI_WORKFLOW,
    runId: 1001,
    attempt: 1,
    status: 'completed',
    conclusion: 'success',
    ...overrides,
  };
}

describe('projectPipelineWorkflowOutcomeDelta', () => {
  it('reports newly observed failures with workflow, run, attempt, and exact conclusion', () => {
    const result = projectPipelineWorkflowOutcomeDelta({
      workflowIds: [CI_WORKFLOW, SECURITY_WORKFLOW],
      baseline: {
        scope: BASELINE_SCOPE,
        records: [
          makeRecord(BASELINE_SCOPE, { workflowId: CI_WORKFLOW, runId: 100 }),
          makeRecord(BASELINE_SCOPE, { workflowId: SECURITY_WORKFLOW, runId: 101 }),
        ],
      },
      current: {
        scope: CURRENT_SCOPE,
        records: [
          makeRecord(CURRENT_SCOPE, {
            workflowId: CI_WORKFLOW,
            runId: 200,
            attempt: 2,
            status: 'completed',
            conclusion: 'timed_out',
          }),
          makeRecord(CURRENT_SCOPE, {
            workflowId: CI_WORKFLOW,
            runId: 200,
            attempt: 1,
            status: 'completed',
            conclusion: 'failure',
          }),
          makeRecord(CURRENT_SCOPE, { workflowId: SECURITY_WORKFLOW, runId: 201 }),
        ],
      },
    });

    expect(result.repositoryId).toBe(REPOSITORY_ID);
    expect(result.baselineStatus).toBe('completed');
    expect(result.currentStatus).toBe('completed');
    expect(result.newlyFailingWorkflows).toEqual([
      {
        workflowId: CI_WORKFLOW,
        baselineRuns: [
          {
            workflowId: CI_WORKFLOW,
            runId: 100,
            attempt: 1,
            state: 'completed',
            status: 'completed',
            conclusion: 'success',
          },
        ],
        contributingFailures: [
          {
            workflowId: CI_WORKFLOW,
            runId: 200,
            attempt: 2,
            state: 'completed',
            status: 'completed',
            conclusion: 'timed_out',
          },
        ],
        currentHasPending: false,
        currentHasNonSuccess: false,
        currentTruncated: false,
      },
    ]);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.newlyFailingWorkflows)).toBe(true);
    expect(Object.isFrozen(result.workflows)).toBe(true);
  });

  it('retains multiple distinct runs per workflow even when a higher numeric run ID succeeds', () => {
    const result = projectPipelineWorkflowOutcomeDelta({
      workflowIds: [CI_WORKFLOW],
      baseline: {
        scope: BASELINE_SCOPE,
        records: [
          makeRecord(BASELINE_SCOPE, { runId: 10, conclusion: 'success' }),
          makeRecord(BASELINE_SCOPE, { runId: 20, conclusion: 'success' }),
        ],
      },
      current: {
        scope: CURRENT_SCOPE,
        records: [
          makeRecord(CURRENT_SCOPE, { runId: 500, conclusion: 'failure' }),
          makeRecord(CURRENT_SCOPE, { runId: 999999, conclusion: 'success' }),
        ],
      },
    });

    expect(result.newlyFailingWorkflows).toHaveLength(1);
    const workflow = result.workflows[0]!;
    expect(workflow.outcome).toBe('newly_failing');
    expect(workflow.current.runs).toHaveLength(2);
    expect(workflow.contributingFailures).toEqual([
      {
        workflowId: CI_WORKFLOW,
        runId: 500,
        attempt: 1,
        state: 'completed',
        status: 'completed',
        conclusion: 'failure',
      },
    ]);
  });

  it('treats a successful retry within the same run as superseding its earlier failure', () => {
    const result = projectPipelineWorkflowOutcomeDelta({
      workflowIds: [CI_WORKFLOW],
      baseline: {
        scope: BASELINE_SCOPE,
        records: [
          makeRecord(BASELINE_SCOPE, { runId: 100, attempt: 1, conclusion: 'failure' }),
          makeRecord(BASELINE_SCOPE, { runId: 100, attempt: 2, conclusion: 'success' }),
        ],
      },
      current: {
        scope: CURRENT_SCOPE,
        records: [
          makeRecord(CURRENT_SCOPE, { runId: 200, attempt: 1, conclusion: 'startup_failure' }),
          makeRecord(CURRENT_SCOPE, { runId: 200, attempt: 2, conclusion: 'success' }),
        ],
      },
    });

    expect(result.newlyFailingWorkflows).toEqual([]);
    const workflow = result.workflows[0]!;
    expect(workflow.baseline.allSuccess).toBe(true);
    expect(workflow.current.allSuccess).toBe(true);
    expect(workflow.outcome).toBe('all_success');
  });

  it('does not mark a workflow as newly failing when baseline was already non-success or failing', () => {
    const conclusions = [
      'failure',
      'cancelled',
      'skipped',
      'neutral',
      'stale',
      'action_required',
    ] as const;

    for (const conclusion of conclusions) {
      const result = projectPipelineWorkflowOutcomeDelta({
        workflowIds: [CI_WORKFLOW],
        baseline: {
          scope: BASELINE_SCOPE,
          records: [makeRecord(BASELINE_SCOPE, { runId: 100, conclusion })],
        },
        current: {
          scope: CURRENT_SCOPE,
          records: [makeRecord(CURRENT_SCOPE, { runId: 200, conclusion: 'failure' })],
        },
      });

      expect(result.newlyFailingWorkflows).toEqual([]);
      expect(result.workflows[0]!.baseline.allSuccess).toBe(false);
      expect(result.workflows[0]!.outcome).toBe('still_failing');
    }
  });

  it('keeps cancellations, skips, and pending work distinct from success on current head', () => {
    const cancelled = projectPipelineWorkflowOutcomeDelta({
      workflowIds: [CI_WORKFLOW],
      baseline: {
        scope: BASELINE_SCOPE,
        records: [makeRecord(BASELINE_SCOPE, { runId: 100, conclusion: 'success' })],
      },
      current: {
        scope: CURRENT_SCOPE,
        records: [makeRecord(CURRENT_SCOPE, { runId: 200, conclusion: 'cancelled' })],
      },
    });
    expect(cancelled.newlyFailingWorkflows).toEqual([]);
    expect(cancelled.workflows[0]!.current.allSuccess).toBe(false);
    expect(cancelled.workflows[0]!.current.hasNonSuccess).toBe(true);
    expect(cancelled.workflows[0]!.outcome).toBe('non_success');

    const skipped = projectPipelineWorkflowOutcomeDelta({
      workflowIds: [CI_WORKFLOW],
      baseline: {
        scope: BASELINE_SCOPE,
        records: [makeRecord(BASELINE_SCOPE, { runId: 100, conclusion: 'success' })],
      },
      current: {
        scope: CURRENT_SCOPE,
        records: [makeRecord(CURRENT_SCOPE, { runId: 200, conclusion: 'skipped' })],
      },
    });
    expect(skipped.newlyFailingWorkflows).toEqual([]);
    expect(skipped.workflows[0]!.current.allSuccess).toBe(false);
    expect(skipped.workflows[0]!.outcome).toBe('non_success');

    const pending = projectPipelineWorkflowOutcomeDelta({
      workflowIds: [CI_WORKFLOW],
      baseline: {
        scope: BASELINE_SCOPE,
        records: [makeRecord(BASELINE_SCOPE, { runId: 100, conclusion: 'success' })],
      },
      current: {
        scope: CURRENT_SCOPE,
        records: [
          makeRecord(CURRENT_SCOPE, {
            runId: 200,
            attempt: 1,
            status: 'completed',
            conclusion: 'success',
          }),
          makeRecord(CURRENT_SCOPE, {
            runId: 200,
            attempt: 2,
            status: 'in_progress',
            conclusion: null,
          }),
        ],
      },
    });
    expect(pending.newlyFailingWorkflows).toEqual([]);
    expect(pending.workflows[0]!.current.allSuccess).toBe(false);
    expect(pending.workflows[0]!.current.hasPending).toBe(true);
    expect(pending.workflows[0]!.outcome).toBe('pending');
  });

  it('excludes stale head rows and counts them per side without affecting outcome', () => {
    const result = projectPipelineWorkflowOutcomeDelta({
      workflowIds: [CI_WORKFLOW],
      baseline: {
        scope: BASELINE_SCOPE,
        records: [
          makeRecord(BASELINE_SCOPE, { runId: 100, conclusion: 'success' }),
          makeRecord(BASELINE_SCOPE, { headSha: STALE_HEAD, runId: 900, conclusion: 'failure' }),
        ],
      },
      current: {
        scope: CURRENT_SCOPE,
        records: [
          makeRecord(CURRENT_SCOPE, { runId: 200, conclusion: 'failure' }),
          makeRecord(CURRENT_SCOPE, { headSha: BASELINE_HEAD, runId: 901, conclusion: 'success' }),
        ],
      },
    });

    expect(result.baselineIgnoredOtherHeadCount).toBe(1);
    expect(result.currentIgnoredOtherHeadCount).toBe(1);
    expect(result.newlyFailingWorkflows).toHaveLength(1);
    expect(result.workflows[0]!.baseline.allSuccess).toBe(true);
    expect(result.workflows[0]!.contributingFailures.map((run) => run.runId)).toEqual([200]);
  });

  it('withholds newly failing classification when baseline has missing pages (truncated)', () => {
    const result = projectPipelineWorkflowOutcomeDelta({
      workflowIds: [CI_WORKFLOW],
      baseline: {
        scope: BASELINE_SCOPE,
        truncated: true,
        records: [makeRecord(BASELINE_SCOPE, { runId: 100, conclusion: 'success' })],
      },
      current: {
        scope: CURRENT_SCOPE,
        records: [makeRecord(CURRENT_SCOPE, { runId: 200, conclusion: 'failure' })],
      },
    });

    expect(result.baselineTruncated).toBe(true);
    expect(result.baselineStatus).toBe('incomplete');
    expect(result.workflows[0]!.baseline.allSuccess).toBe(false);
    expect(result.newlyFailingWorkflows).toEqual([]);
  });

  it('keeps observed failures visible when current has missing pages (truncated)', () => {
    const withFailure = projectPipelineWorkflowOutcomeDelta({
      workflowIds: [CI_WORKFLOW],
      baseline: {
        scope: BASELINE_SCOPE,
        records: [makeRecord(BASELINE_SCOPE, { runId: 100, conclusion: 'success' })],
      },
      current: {
        scope: CURRENT_SCOPE,
        truncated: true,
        records: [makeRecord(CURRENT_SCOPE, { runId: 200, conclusion: 'failure' })],
      },
    });

    expect(withFailure.currentTruncated).toBe(true);
    expect(withFailure.currentStatus).toBe('incomplete');
    expect(withFailure.newlyFailingWorkflows).toHaveLength(1);
    expect(withFailure.newlyFailingWorkflows[0]!.currentTruncated).toBe(true);

    const withoutFailure = projectPipelineWorkflowOutcomeDelta({
      workflowIds: [CI_WORKFLOW],
      baseline: {
        scope: BASELINE_SCOPE,
        records: [makeRecord(BASELINE_SCOPE, { runId: 100, conclusion: 'success' })],
      },
      current: {
        scope: CURRENT_SCOPE,
        truncated: true,
        records: [makeRecord(CURRENT_SCOPE, { runId: 200, conclusion: 'success' })],
      },
    });

    expect(withoutFailure.newlyFailingWorkflows).toEqual([]);
    expect(withoutFailure.workflows[0]!.current.allSuccess).toBe(false);
    expect(withoutFailure.workflows[0]!.outcome).toBe('incomplete');
  });

  it('produces identical results when workflow and record inputs are reversed', () => {
    const baselineRecords = [
      makeRecord(BASELINE_SCOPE, {
        workflowId: CI_WORKFLOW,
        runId: 10,
        attempt: 1,
        conclusion: 'failure',
      }),
      makeRecord(BASELINE_SCOPE, {
        workflowId: CI_WORKFLOW,
        runId: 10,
        attempt: 2,
        conclusion: 'success',
      }),
      makeRecord(BASELINE_SCOPE, {
        workflowId: SECURITY_WORKFLOW,
        runId: 11,
        conclusion: 'success',
      }),
    ];
    const currentRecords = [
      makeRecord(CURRENT_SCOPE, { workflowId: CI_WORKFLOW, runId: 20, conclusion: 'success' }),
      makeRecord(CURRENT_SCOPE, {
        workflowId: CI_WORKFLOW,
        runId: 21,
        attempt: 1,
        conclusion: 'failure',
      }),
      makeRecord(CURRENT_SCOPE, {
        workflowId: SECURITY_WORKFLOW,
        runId: 22,
        conclusion: 'success',
      }),
    ];

    const forward = projectPipelineWorkflowOutcomeDelta({
      workflowIds: [CI_WORKFLOW, SECURITY_WORKFLOW],
      baseline: { scope: BASELINE_SCOPE, records: baselineRecords },
      current: { scope: CURRENT_SCOPE, records: currentRecords },
    });

    const reversed = projectPipelineWorkflowOutcomeDelta({
      workflowIds: [SECURITY_WORKFLOW, CI_WORKFLOW],
      baseline: { scope: BASELINE_SCOPE, records: [...baselineRecords].reverse() },
      current: { scope: CURRENT_SCOPE, records: [...currentRecords].reverse() },
    });

    expect(reversed).toEqual(forward);
  });

  it('rejects mismatched repositories between baseline and current sides or within records', () => {
    expect(() =>
      projectPipelineWorkflowOutcomeDelta({
        workflowIds: [CI_WORKFLOW],
        baseline: {
          scope: BASELINE_SCOPE,
          records: [makeRecord(BASELINE_SCOPE)],
        },
        current: {
          scope: { repositoryId: REPOSITORY_ID + 1, headSha: CURRENT_HEAD },
          records: [makeRecord({ repositoryId: REPOSITORY_ID + 1, headSha: CURRENT_HEAD })],
        },
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_scope'));

    expect(() =>
      projectPipelineWorkflowOutcomeDelta({
        workflowIds: [CI_WORKFLOW],
        baseline: {
          scope: BASELINE_SCOPE,
          records: [makeRecord(BASELINE_SCOPE, { repositoryId: REPOSITORY_ID + 1 })],
        },
        current: {
          scope: CURRENT_SCOPE,
          records: [makeRecord(CURRENT_SCOPE)],
        },
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_scope'));
  });

  it('rejects malformed request or side containers with invalid_input', () => {
    expect(() =>
      projectPipelineWorkflowOutcomeDelta({
        workflowIds: [CI_WORKFLOW],
        baseline: null as unknown as {
          scope: PipelineRunScope;
          records: PipelineRunHistoryRecord[];
        },
        current: { scope: CURRENT_SCOPE, records: [] },
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_input'));
  });
});
