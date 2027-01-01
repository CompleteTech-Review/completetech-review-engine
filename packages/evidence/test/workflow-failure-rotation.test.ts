import { describe, expect, it } from 'vitest';
import type { PipelineRunHistoryRecord, PipelineRunScope } from '../src/pipeline-run-history.js';
import { projectPipelineWorkflowOutcomeDelta } from '../src/pipeline-workflow-outcome-delta.js';

const REPOSITORY_ID = 42;
const BASELINE_HEAD = 'a'.repeat(40);
const CURRENT_HEAD = 'b'.repeat(40);
const RECOVERED = '.github/workflows/build.yml';
const ROTATED = '.github/workflows/deploy.yml';
const WORKFLOW_IDS = [RECOVERED, ROTATED];

const baselineScope: PipelineRunScope = { repositoryId: REPOSITORY_ID, headSha: BASELINE_HEAD };
const currentScope: PipelineRunScope = { repositoryId: REPOSITORY_ID, headSha: CURRENT_HEAD };

function run(
  scope: PipelineRunScope,
  workflowId: string,
  runId: number,
  attempt: number,
  status: PipelineRunHistoryRecord['status'],
  conclusion: PipelineRunHistoryRecord['conclusion'],
): PipelineRunHistoryRecord {
  return { ...scope, workflowId, runId, attempt, status, conclusion };
}

// Labels are authored from the synthetic history, separately from projection output.
const fixture = {
  baseline: [
    run(baselineScope, RECOVERED, 110, 1, 'completed', 'failure'),
    run(baselineScope, ROTATED, 120, 1, 'completed', 'success'),
  ],
  current: [
    run(currentScope, RECOVERED, 210, 1, 'completed', 'success'),
    run(currentScope, ROTATED, 220, 1, 'completed', 'failure'),
    run(currentScope, ROTATED, 220, 2, 'completed', 'timed_out'),
    run(currentScope, ROTATED, 221, 1, 'completed', 'cancelled'),
    run(currentScope, ROTATED, 222, 1, 'in_progress', null),
  ],
  currentTruncated: true,
  labels: {
    recoveredWorkflowId: RECOVERED,
    newlyFailing: [
      {
        workflowId: ROTATED,
        contributingRuns: [{ runId: 220, latestAttempt: 2, conclusion: 'timed_out' }],
        pendingRunIds: [222],
        hasNonSuccessSibling: true,
        historyIncomplete: true,
      },
    ],
  },
} as const;

function score(expected: readonly string[], observed: readonly string[]) {
  const expectedSet = new Set(expected);
  const observedSet = new Set(observed);
  const truePositives = [...observedSet].filter((id) => expectedSet.has(id)).length;
  const falsePositives = observedSet.size - truePositives;
  const misses = expectedSet.size - truePositives;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: truePositives / observedSet.size,
    recall: truePositives / expectedSet.size,
  };
}

describe('PipelineGuard workflow failure rotation replay', () => {
  it('tracks workflow identity and run evidence while aggregate failures stay unchanged', () => {
    const result = projectPipelineWorkflowOutcomeDelta({
      workflowIds: WORKFLOW_IDS,
      baseline: { scope: baselineScope, records: fixture.baseline },
      current: {
        scope: currentScope,
        records: fixture.current,
        truncated: fixture.currentTruncated,
      },
    });

    const baselineFailureCount = result.workflows.reduce(
      (total, workflow) => total + workflow.baseline.failureRuns.length,
      0,
    );
    const currentFailureCount = result.workflows.reduce(
      (total, workflow) => total + workflow.current.failureRuns.length,
      0,
    );
    expect({ baselineFailureCount, currentFailureCount }).toEqual({
      baselineFailureCount: 1,
      currentFailureCount: 1,
    });

    const recovered = result.workflows.find(
      (workflow) => workflow.workflowId === fixture.labels.recoveredWorkflowId,
    )!;
    expect(recovered.outcome).toBe('incomplete');
    expect(recovered.baseline.runs).toEqual([
      {
        workflowId: RECOVERED,
        runId: 110,
        attempt: 1,
        state: 'completed',
        status: 'completed',
        conclusion: 'failure',
      },
    ]);
    expect(recovered.current.allSuccess).toBe(false);
    expect(recovered.current.runs.map(({ conclusion }) => conclusion)).toEqual(['success']);

    const observed = result.newlyFailingWorkflows;
    const label = fixture.labels.newlyFailing[0]!;
    expect(observed.map((entry) => entry.workflowId)).toEqual([label.workflowId]);
    expect(observed[0]).toMatchObject({
      workflowId: label.workflowId,
      contributingFailures: [
        {
          workflowId: label.workflowId,
          runId: label.contributingRuns[0]!.runId,
          attempt: label.contributingRuns[0]!.latestAttempt,
          state: 'completed',
          status: 'completed',
          conclusion: label.contributingRuns[0]!.conclusion,
        },
      ],
      currentHasPending: label.pendingRunIds.length > 0,
      currentHasNonSuccess: label.hasNonSuccessSibling,
      currentTruncated: label.historyIncomplete,
    });
    expect(observed[0]!.baselineRuns.map(({ workflowId }) => workflowId)).toEqual([
      label.workflowId,
    ]);

    const expectedIds = fixture.labels.newlyFailing.map(({ workflowId }) => workflowId);
    const observedIds = observed.map(({ workflowId }) => workflowId);
    expect(score(expectedIds, observedIds)).toEqual({
      truePositives: 1,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(result.currentStatus).toBe('incomplete');
    expect(result.currentTruncated).toBe(true);
  });

  it('scores an exchanged workflow label as one miss and one false positive', () => {
    const result = projectPipelineWorkflowOutcomeDelta({
      workflowIds: WORKFLOW_IDS,
      baseline: { scope: baselineScope, records: fixture.baseline },
      current: {
        scope: currentScope,
        records: fixture.current,
        truncated: fixture.currentTruncated,
      },
    });
    const expectedIds = fixture.labels.newlyFailing.map(({ workflowId }) => workflowId);
    const exchangedLabels = [fixture.labels.recoveredWorkflowId];

    expect(
      score(
        exchangedLabels,
        result.newlyFailingWorkflows.map(({ workflowId }) => workflowId),
      ),
    ).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
    expect(expectedIds).toEqual([ROTATED]);
  });
});
