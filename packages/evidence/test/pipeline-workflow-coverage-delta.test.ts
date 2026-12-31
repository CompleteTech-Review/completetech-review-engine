import { describe, expect, it } from 'vitest';
import {
  PipelineRunHistoryError,
  projectPipelineRunHistory,
  type PipelineRunHistoryRecord,
  type PipelineRunScope,
} from '../src/pipeline-run-history.js';
import { readPipelineRunHistoryPages } from '../src/pipeline-history-pages.js';
import { comparePipelineWorkflowCoverageDelta } from '../src/pipeline-workflow-coverage-delta.js';

const REPOSITORY_ID = 42;
const BEFORE: PipelineRunScope = { repositoryId: REPOSITORY_ID, headSha: 'a'.repeat(40) };
const AFTER: PipelineRunScope = { repositoryId: REPOSITORY_ID, headSha: 'b'.repeat(40) };
const WORKFLOWS = ['build.yml', 'lint.yml', 'security.yml', 'new.yml'];

function record(
  scope: PipelineRunScope,
  workflowId: string,
  overrides: Partial<PipelineRunHistoryRecord> = {},
): PipelineRunHistoryRecord {
  return {
    ...scope,
    workflowId,
    runId: workflowId.length * 100,
    attempt: 1,
    status: 'completed',
    conclusion: 'success',
    ...overrides,
  };
}

function project(scope: PipelineRunScope, records: PipelineRunHistoryRecord[]) {
  return projectPipelineRunHistory({ scope, workflowIds: WORKFLOWS, records });
}

describe('comparePipelineWorkflowCoverageDelta', () => {
  it('reports losses, new observations and retained coverage while preserving statuses', () => {
    const before = project(BEFORE, [
      record(BEFORE, 'build.yml', { conclusion: 'failure' }),
      record(BEFORE, 'lint.yml'),
      record(BEFORE, 'security.yml'),
    ]);
    const after = project(AFTER, [
      record(AFTER, 'build.yml', { status: 'in_progress', conclusion: null }),
      record(AFTER, 'security.yml', { attempt: 2, conclusion: 'timed_out' }),
      record(AFTER, 'security.yml', { attempt: 1, conclusion: 'failure' }),
      record(AFTER, 'new.yml', { conclusion: 'cancelled' }),
    ]);

    const delta = comparePipelineWorkflowCoverageDelta({ before, after });

    expect(delta.historyComplete).toBe(true);
    expect(delta.lostWorkflowIds).toEqual(['lint.yml']);
    expect(delta.newlyObservedWorkflowIds).toEqual(['new.yml']);
    expect(delta.retainedWorkflowIds).toEqual(['build.yml', 'security.yml']);
    expect(delta.entries.map(({ workflowId, change }) => [workflowId, change])).toEqual([
      ['build.yml', 'retained'],
      ['lint.yml', 'lost'],
      ['new.yml', 'new'],
      ['security.yml', 'retained'],
    ]);
    expect(delta.entries.find(({ workflowId }) => workflowId === 'build.yml')).toMatchObject({
      beforeStatus: 'completed',
      afterStatus: 'pending',
    });
    expect(delta.entries.find(({ workflowId }) => workflowId === 'security.yml')).toMatchObject({
      beforeStatus: 'completed',
      afterStatus: 'completed',
    });
    expect(
      after.workflows.find(({ workflowId }) => workflowId === 'security.yml')?.runs[0]?.attempts,
    ).toHaveLength(2);
  });

  it('does not report a loss when either page sequence is incomplete', async () => {
    const before = project(BEFORE, [record(BEFORE, 'lint.yml')]);
    const after = await readPipelineRunHistoryPages({
      scope: AFTER,
      workflowIds: WORKFLOWS,
      readPage: async () => ({
        scope: AFTER,
        records: [record(AFTER, 'build.yml')],
        nextCursor: null,
        complete: false,
      }),
    });

    const delta = comparePipelineWorkflowCoverageDelta({ before, after });
    expect(delta.historyComplete).toBe(false);
    expect(delta.lostWorkflowIds).toEqual([]);
    expect(delta.entries.find(({ workflowId }) => workflowId === 'lint.yml')?.change).toBe(
      'missing',
    );
    expect(delta.newlyObservedWorkflowIds).toEqual(['build.yml']);
  });

  it('produces the same workflow result for permuted records', () => {
    const beforeRecords = [record(BEFORE, 'build.yml'), record(BEFORE, 'security.yml')];
    const afterRecords = [record(AFTER, 'new.yml'), record(AFTER, 'security.yml')];
    const first = comparePipelineWorkflowCoverageDelta({
      before: project(BEFORE, beforeRecords),
      after: project(AFTER, afterRecords),
    });
    const permuted = comparePipelineWorkflowCoverageDelta({
      before: project(BEFORE, [...beforeRecords].reverse()),
      after: project(AFTER, [...afterRecords].reverse()),
    });
    expect(permuted).toEqual(first);
  });

  it('rejects a projection from another repository', () => {
    const unrelated = project({ repositoryId: 43, headSha: AFTER.headSha }, []);
    expect(() =>
      comparePipelineWorkflowCoverageDelta({ before: project(BEFORE, []), after: unrelated }),
    ).toThrowError(new PipelineRunHistoryError('invalid_scope'));
  });

  it('keeps repository mismatch in raw observations fail closed', () => {
    expect(() =>
      projectPipelineRunHistory({
        scope: BEFORE,
        workflowIds: WORKFLOWS,
        records: [record({ repositoryId: 43, headSha: BEFORE.headSha }, 'build.yml')],
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_scope'));
  });
});
