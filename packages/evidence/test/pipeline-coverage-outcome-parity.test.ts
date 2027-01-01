import { describe, expect, it } from 'vitest';
import {
  type PipelineRunHistoryRecord,
  type PipelineRunScope,
} from '../src/pipeline-run-history.js';
import { readPipelineRunHistoryPages } from '../src/pipeline-history-pages.js';
import { projectPipelineWorkflowOutcomeDelta } from '../src/pipeline-workflow-outcome-delta.js';
import { comparePipelineWorkflowCoverageDelta } from '../src/pipeline-workflow-coverage-delta.js';

const REPOSITORY_ID = 42;
const BEFORE: PipelineRunScope = { repositoryId: REPOSITORY_ID, headSha: 'a'.repeat(40) };
const AFTER: PipelineRunScope = { repositoryId: REPOSITORY_ID, headSha: 'b'.repeat(40) };
const WORKFLOWS = [
  'absent.yml',
  'pending.yml',
  'recovered.yml',
  'removed-failure.yml',
  'still-failing.yml',
  'new-failure.yml',
];

function record(
  scope: PipelineRunScope,
  workflowId: string,
  runId: number,
  overrides: Partial<PipelineRunHistoryRecord> = {},
): PipelineRunHistoryRecord {
  return {
    ...scope,
    workflowId,
    runId,
    attempt: 1,
    status: 'completed',
    conclusion: 'success',
    ...overrides,
  };
}

async function collect(
  scope: PipelineRunScope,
  rows: readonly PipelineRunHistoryRecord[],
  complete: boolean,
) {
  const originalRows = rows.map((row) => ({ ...row }));
  const projection = await readPipelineRunHistoryPages({
    scope,
    workflowIds: WORKFLOWS,
    readPage: async (cursor) => {
      const page = cursor === null ? originalRows.slice(0, 4) : originalRows.slice(4);
      return {
        scope,
        records: page,
        nextCursor: cursor === null && originalRows.length > 4 ? 'next' : null,
        complete: cursor !== null || originalRows.length <= 4 ? complete : false,
      };
    },
  });
  return { projection, originalRows };
}

describe('PipelineGuard coverage and outcome parity replay', () => {
  it('compares the same labeled paged histories and retains attempts split across pages', async () => {
    const beforeRows = [
      record(BEFORE, 'removed-failure.yml', 20, { conclusion: 'failure' }),
      record(BEFORE, 'still-failing.yml', 30, { conclusion: 'timed_out' }),
      record(BEFORE, 'new-failure.yml', 40),
      record(BEFORE, 'recovered.yml', 10, { attempt: 1, conclusion: 'failure' }),
      record(BEFORE, 'recovered.yml', 10, { attempt: 2, conclusion: 'success' }),
    ];
    const afterRows = [
      record(AFTER, 'pending.yml', 50, { status: 'in_progress', conclusion: null }),
      record(AFTER, 'still-failing.yml', 70, { conclusion: 'startup_failure' }),
      record(AFTER, 'new-failure.yml', 80, { conclusion: 'failure' }),
      record(AFTER, 'recovered.yml', 60, { attempt: 1, conclusion: 'failure' }),
      record(AFTER, 'recovered.yml', 60, { attempt: 2, conclusion: 'success' }),
    ];
    const [before, after] = await Promise.all([
      collect(BEFORE, beforeRows, true),
      collect(AFTER, afterRows, true),
    ]);

    const coverage = comparePipelineWorkflowCoverageDelta({
      before: before.projection,
      after: after.projection,
    });
    const outcome = projectPipelineWorkflowOutcomeDelta({
      workflowIds: WORKFLOWS,
      baseline: {
        scope: BEFORE,
        records: before.originalRows,
        truncated: before.projection.truncated,
      },
      current: { scope: AFTER, records: after.originalRows, truncated: after.projection.truncated },
    });

    expect(coverage.historyComplete).toBe(true);
    expect(coverage.lostWorkflowIds).toEqual(['removed-failure.yml']);
    expect(coverage.newlyObservedWorkflowIds).toEqual(['pending.yml']);
    expect(coverage.retainedWorkflowIds).toEqual([
      'new-failure.yml',
      'recovered.yml',
      'still-failing.yml',
    ]);
    expect(coverage.entries.find(({ workflowId }) => workflowId === 'pending.yml')).toMatchObject({
      change: 'new',
      beforeStatus: 'missing',
      afterStatus: 'pending',
    });
    expect(
      coverage.entries.find(({ workflowId }) => workflowId === 'removed-failure.yml')?.change,
    ).toBe('lost');
    expect(outcome.workflows.map(({ workflowId, outcome: label }) => [workflowId, label])).toEqual([
      ['absent.yml', 'missing'],
      ['new-failure.yml', 'newly_failing'],
      ['pending.yml', 'pending'],
      ['recovered.yml', 'all_success'],
      ['removed-failure.yml', 'missing'],
      ['still-failing.yml', 'still_failing'],
    ]);
    expect(
      outcome.workflows.find(({ workflowId }) => workflowId === 'recovered.yml')?.current.runs,
    ).toEqual([
      {
        workflowId: 'recovered.yml',
        runId: 60,
        attempt: 2,
        state: 'completed',
        status: 'completed',
        conclusion: 'success',
      },
    ]);
    expect(
      outcome.workflows.find(({ workflowId }) => workflowId === 'still-failing.yml')
        ?.contributingFailures,
    ).toEqual([]);
    expect(
      outcome.newlyFailingWorkflows.map(({ workflowId, contributingFailures }) => [
        workflowId,
        contributingFailures.map(({ runId, attempt, conclusion }) => ({
          runId,
          attempt,
          conclusion,
        })),
      ]),
    ).toEqual([['new-failure.yml', [{ runId: 80, attempt: 1, conclusion: 'failure' }]]]);
  });

  it('varies completeness by side and withholds only conclusions unsupported by incomplete history', async () => {
    const beforeRows = [
      record(BEFORE, 'gone.yml', 1),
      record(BEFORE, 'stable.yml', 2),
      record(BEFORE, 'new-failure.yml', 4),
    ];
    const afterRows = [record(AFTER, 'new-failure.yml', 3, { conclusion: 'failure' })];
    const incompleteBefore = await collect(BEFORE, beforeRows, false);
    const completeAfter = await collect(AFTER, afterRows, true);
    const coverageOneWay = comparePipelineWorkflowCoverageDelta({
      before: incompleteBefore.projection,
      after: completeAfter.projection,
    });
    const outcomeOneWay = projectPipelineWorkflowOutcomeDelta({
      workflowIds: ['gone.yml', 'stable.yml', 'new-failure.yml'],
      baseline: { scope: BEFORE, records: incompleteBefore.originalRows, truncated: true },
      current: { scope: AFTER, records: completeAfter.originalRows, truncated: false },
    });
    expect(coverageOneWay.historyComplete).toBe(false);
    expect(coverageOneWay.lostWorkflowIds).toEqual([]);
    expect(coverageOneWay.retainedWorkflowIds).toEqual(['new-failure.yml']);
    expect(outcomeOneWay.newlyFailingWorkflows).toEqual([]);

    const completeBefore = await collect(BEFORE, beforeRows, true);
    const incompleteAfter = await collect(AFTER, afterRows, false);
    const coverageOtherWay = comparePipelineWorkflowCoverageDelta({
      before: completeBefore.projection,
      after: incompleteAfter.projection,
    });
    const outcomeOtherWay = projectPipelineWorkflowOutcomeDelta({
      workflowIds: ['gone.yml', 'stable.yml', 'new-failure.yml'],
      baseline: { scope: BEFORE, records: completeBefore.originalRows, truncated: false },
      current: { scope: AFTER, records: incompleteAfter.originalRows, truncated: true },
    });
    expect(coverageOtherWay.historyComplete).toBe(false);
    expect(coverageOtherWay.lostWorkflowIds).toEqual([]);
    expect(outcomeOtherWay.newlyFailingWorkflows).toMatchObject([
      {
        workflowId: 'new-failure.yml',
        currentTruncated: true,
        contributingFailures: [{ runId: 3, attempt: 1, conclusion: 'failure' }],
      },
    ]);
    expect(
      outcomeOtherWay.workflows.find(({ workflowId }) => workflowId === 'new-failure.yml')?.outcome,
    ).toBe('newly_failing');
  });
});
