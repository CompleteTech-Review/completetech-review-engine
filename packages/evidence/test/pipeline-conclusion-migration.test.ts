import { describe, expect, it } from 'vitest';
import {
  PipelineRunHistoryError,
  type PipelineRunHistoryRecord,
  type PipelineRunScope,
} from '../src/pipeline-run-history.js';
import { projectPipelineConclusionMigration } from '../src/pipeline-conclusion-migration.js';

const BASE: PipelineRunScope = { repositoryId: 42, headSha: 'a'.repeat(40) };
const NEXT: PipelineRunScope = { repositoryId: 42, headSha: 'b'.repeat(40) };
const CI = '.github/workflows/ci.yml';

function record(
  scope: PipelineRunScope,
  overrides: Partial<PipelineRunHistoryRecord> = {},
): PipelineRunHistoryRecord {
  return {
    ...scope,
    workflowId: CI,
    runId: 1,
    attempt: 1,
    status: 'completed',
    conclusion: 'success',
    ...overrides,
  };
}

function project(
  before: readonly PipelineRunHistoryRecord[],
  after: readonly PipelineRunHistoryRecord[],
) {
  return projectPipelineConclusionMigration({
    workflowIds: [CI],
    baseline: { scope: BASE, records: before },
    current: { scope: NEXT, records: after },
  });
}

describe('projectPipelineConclusionMigration', () => {
  it('shows failure to cancellation even when both sides are unsuccessful', () => {
    const result = project(
      [record(BASE, { conclusion: 'failure' })],
      [record(NEXT, { conclusion: 'cancelled' })],
    );

    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.workflows[0]!.transitions).toContainEqual({
      conclusion: 'failure',
      baselineCount: 1,
      currentCount: 0,
      delta: -1,
    });
    expect(result.workflows[0]!.transitions).toContainEqual({
      conclusion: 'cancelled',
      baselineCount: 0,
      currentCount: 1,
      delta: 1,
    });
  });

  it('uses the effective attempt and excludes a timed out attempt followed by success', () => {
    const result = project(
      [record(BASE, { runId: 10, attempt: 1, conclusion: 'failure' })],
      [
        record(NEXT, { runId: 20, attempt: 1, conclusion: 'timed_out' }),
        record(NEXT, { runId: 20, attempt: 2, conclusion: 'success' }),
      ],
    );
    const workflow = result.workflows[0]!;

    expect(workflow.current.completedRuns).toEqual([
      { runId: 20, effectiveAttempt: 2, conclusion: 'success' },
    ]);
    expect(workflow.current.counts.timed_out).toBe(0);
    expect(workflow.current.counts.success).toBe(1);
  });

  it('counts multiple runs independently and exposes category changes hidden by equal totals', () => {
    const result = project(
      [
        record(BASE, { runId: 1, conclusion: 'failure' }),
        record(BASE, { runId: 2, conclusion: 'success' }),
      ],
      [
        record(NEXT, { runId: 101, conclusion: 'cancelled' }),
        record(NEXT, { runId: 102, conclusion: 'success' }),
      ],
    );
    const workflow = result.workflows[0]!;

    expect(workflow.baseline.completedRuns).toHaveLength(2);
    expect(workflow.current.completedRuns).toHaveLength(2);
    expect(workflow.transitions.find((row) => row.conclusion === 'failure')).toMatchObject({
      baselineCount: 1,
      currentCount: 0,
      delta: -1,
    });
    expect(workflow.transitions.find((row) => row.conclusion === 'cancelled')).toMatchObject({
      baselineCount: 0,
      currentCount: 1,
      delta: 1,
    });
  });

  it('deduplicates records and is stable under shuffled pages', () => {
    const a = record(BASE, { runId: 10, conclusion: 'failure' });
    const b = record(BASE, { runId: 11, conclusion: 'cancelled' });
    const first = project([a, b, { ...a }], [record(NEXT, { runId: 20 })]);
    const shuffled = project([b, { ...a }, a], [record(NEXT, { runId: 20 })]);

    expect(first).toEqual(shuffled);
    expect(first.baselineDeduplicatedCount).toBe(1);
    expect(first.workflows[0]!.baseline.completedRuns).toHaveLength(2);
  });

  it('keeps pending, missing, and incomplete histories outside completed category counts', () => {
    const result = project([record(BASE, { status: 'in_progress', conclusion: null })], []);
    expect(result.workflows[0]!.baseline).toMatchObject({ status: 'pending', pendingRunCount: 1 });
    expect(result.workflows[0]!.baseline.completedRuns).toEqual([]);
    expect(result.workflows[0]!.current).toMatchObject({ status: 'missing', pendingRunCount: 0 });

    const incomplete = projectPipelineConclusionMigration({
      workflowIds: [CI],
      baseline: { scope: BASE, records: [record(BASE)], truncated: true },
      current: { scope: NEXT, records: [record(NEXT)] },
    });
    expect(incomplete.workflows[0]!.baseline.status).toBe('incomplete');
    expect(incomplete.workflows[0]!.baseline.counts.success).toBe(1);
  });

  it('rejects invalid repository scope', () => {
    expect(() =>
      projectPipelineConclusionMigration({
        workflowIds: [CI],
        baseline: { scope: BASE, records: [] },
        current: { scope: { ...NEXT, repositoryId: 99 }, records: [] },
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_scope'));
  });
});
