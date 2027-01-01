import { describe, expect, it } from 'vitest';
import type { PipelineRunHistoryRecord, PipelineRunScope } from '../src/pipeline-run-history.js';
import { projectPipelineRetryOscillation } from '../src/pipeline-retry-oscillation.js';

const SCOPE: PipelineRunScope = { repositoryId: 42, headSha: 'a'.repeat(40) };
const OTHER_HEAD = 'b'.repeat(40);
const CI = '.github/workflows/ci.yml';
const SECURITY = '.github/workflows/security.yml';

function row(
  workflowId: string,
  runId: number,
  attempt: number,
  conclusion: PipelineRunHistoryRecord['conclusion'],
  status: PipelineRunHistoryRecord['status'] = 'completed',
  headSha = SCOPE.headSha,
): PipelineRunHistoryRecord {
  return { ...SCOPE, headSha, workflowId, runId, attempt, status, conclusion };
}

describe('projectPipelineRetryOscillation', () => {
  it('reports maximal success stretches and exact witnesses per run and workflow', () => {
    const result = projectPipelineRetryOscillation({
      scope: SCOPE,
      workflowIds: [CI, SECURITY],
      records: [
        // Repeated oscillations, with shuffled duplicate row for attempt 3.
        row(CI, 10, 5, 'timed_out'),
        row(CI, 10, 4, 'success'),
        row(CI, 10, 1, 'failure'),
        row(CI, 10, 3, 'success'),
        row(CI, 10, 2, 'success'),
        row(CI, 10, 3, 'success'),
        row(CI, 10, 6, 'success'),
        row(CI, 10, 7, 'failure'),
        // Same workflow, separate run: no cross-run witness.
        row(CI, 11, 1, 'failure'),
        row(CI, 11, 2, 'success'),
        row(CI, 12, 1, 'success'),
        row(CI, 12, 2, 'failure'),
        // Same workflow identity on another head is ignored.
        row(CI, 13, 1, 'failure', 'completed', OTHER_HEAD),
      ],
    });

    expect(result.status).toBe('observed');
    expect(result.recurrenceCount).toBe(2);
    expect(result.workflowsWithRecurrence).toBe(1);
    expect(result.ignoredOtherHeadCount).toBe(1);
    expect(result.deduplicatedCount).toBe(1);
    expect(result.workflows[0]!.recurrences).toEqual([
      {
        workflowId: CI,
        runId: 10,
        precedingFailure: { attempt: 1, conclusion: 'failure' },
        successfulAttempts: [2, 3, 4],
        renewedFailure: { attempt: 5, conclusion: 'timed_out' },
      },
      {
        workflowId: CI,
        runId: 10,
        precedingFailure: { attempt: 5, conclusion: 'timed_out' },
        successfulAttempts: [6],
        renewedFailure: { attempt: 7, conclusion: 'failure' },
      },
    ]);
    expect(result.workflows[1]).toMatchObject({ workflowId: SECURITY, recurrenceCount: 0 });
  });

  it('does not bridge adjacent failures, missing ordinals, pending attempts, or unrelated conclusions', () => {
    const records = [
      row(CI, 20, 1, 'failure'),
      row(CI, 20, 2, 'failure'),
      row(CI, 20, 3, 'failure'),
      row(CI, 20, 4, 'success'),
      row(CI, 21, 1, 'failure'),
      row(CI, 21, 2, 'success'),
      row(CI, 21, 4, 'failure'),
      row(CI, 22, 1, 'failure'),
      row(CI, 22, 2, 'success'),
      row(CI, 22, 3, null, 'in_progress'),
      row(CI, 22, 4, 'failure'),
      row(CI, 23, 1, 'failure'),
      row(CI, 23, 2, 'success'),
      row(CI, 23, 3, 'cancelled'),
      row(CI, 23, 4, 'failure'),
    ];
    const result = projectPipelineRetryOscillation({ scope: SCOPE, workflowIds: [CI], records });
    expect(result.status).toBe('none');
    expect(result.recurrenceCount).toBe(0);
    expect(result.workflows[0]!.complete).toBe(true);
  });

  it('retains positive observations in truncated history and marks negative results incomplete', () => {
    const observed = projectPipelineRetryOscillation({
      scope: SCOPE,
      workflowIds: [CI],
      truncated: true,
      records: [row(CI, 30, 1, 'failure'), row(CI, 30, 2, 'success'), row(CI, 30, 3, 'failure')],
    });
    expect(observed.status).toBe('observed');
    expect(observed.workflows[0]!.complete).toBe(false);
    expect(observed.recurrenceCount).toBe(1);

    const incomplete = projectPipelineRetryOscillation({
      scope: SCOPE,
      workflowIds: [CI],
      truncated: true,
      records: [],
    });
    expect(incomplete.status).toBe('incomplete');
    expect(incomplete.workflowsWithRecurrence).toBe(0);

    const pending = projectPipelineRetryOscillation({
      scope: SCOPE,
      workflowIds: [CI],
      records: [row(CI, 31, 1, null, 'in_progress')],
    });
    expect(pending.status).toBe('incomplete');
    expect(pending.workflows[0]!.complete).toBe(false);
  });
});
