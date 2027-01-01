import { describe, expect, it } from 'vitest';
import {
  PipelineRunHistoryError,
  projectPipelineRunHistory,
  type PipelineRunHistoryRecord,
  type PipelineRunScope,
} from '../src/pipeline-run-history.js';
import { comparePipelineAttemptGapDelta } from '../src/pipeline-attempt-gap-delta.js';

const SCOPE: PipelineRunScope = { repositoryId: 42, headSha: 'a'.repeat(40) };
const WORKFLOWS = ['build.yml', 'lint.yml'];

function record(
  workflowId: string,
  runId: number,
  attempt: number,
  status: PipelineRunHistoryRecord['status'] = 'completed',
): PipelineRunHistoryRecord {
  return {
    ...SCOPE,
    workflowId,
    runId,
    attempt,
    status,
    conclusion: status === 'completed' ? 'success' : null,
  };
}

function project(records: PipelineRunHistoryRecord[], truncated = false) {
  return projectPipelineRunHistory({ scope: SCOPE, workflowIds: WORKFLOWS, records, truncated });
}

function compare(before: PipelineRunHistoryRecord[], after: PipelineRunHistoryRecord[]) {
  return comparePipelineAttemptGapDelta({ before: project(before), after: project(after) });
}

describe('comparePipelineAttemptGapDelta', () => {
  it('reports interior fills and newly missing attempts within the shared horizon', () => {
    const delta = compare(
      [record('build.yml', 10, 1), record('build.yml', 10, 6)],
      [
        record('build.yml', 10, 1),
        record('build.yml', 10, 3),
        record('build.yml', 10, 5),
        record('build.yml', 10, 6),
      ],
    );
    expect(delta.entries[0]).toMatchObject({
      workflowId: 'build.yml',
      runId: 10,
      change: 'retained',
      sharedObservedHorizon: 6,
      filledGaps: [
        { start: 3, end: 3 },
        { start: 5, end: 5 },
      ],
      newlyMissingAttempts: [],
    });
    expect(delta.entries).toHaveLength(1);
  });

  it('splits intervals when only part of a gap is filled', () => {
    const delta = compare(
      [record('build.yml', 10, 1), record('build.yml', 10, 6)],
      [record('build.yml', 10, 1), record('build.yml', 10, 3), record('build.yml', 10, 6)],
    );
    expect(delta.entries[0]?.filledGaps).toEqual([{ start: 3, end: 3 }]);
    expect(delta.entries[0]?.newlyMissingAttempts).toEqual([]);
    expect(delta.afterCoverage.workflows[0]?.runs[0]?.missingIntervals).toEqual([
      { start: 2, end: 2 },
      { start: 4, end: 5 },
    ]);
  });

  it('compares ordinals rather than aggregate missing counts', () => {
    const delta = compare(
      [record('build.yml', 10, 1), record('build.yml', 10, 5)],
      [record('build.yml', 10, 2), record('build.yml', 10, 5)],
    );
    expect(delta.entries[0]?.filledGaps).toEqual([{ start: 2, end: 2 }]);
    expect(delta.entries[0]?.newlyMissingAttempts).toEqual([{ start: 1, end: 1 }]);
  });

  it('is stable when records arrive in a different order', () => {
    const before = [
      record('build.yml', 10, 1),
      record('build.yml', 10, 5),
      record('lint.yml', 20, 2),
    ];
    const after = [
      record('build.yml', 10, 1),
      record('build.yml', 10, 3),
      record('lint.yml', 20, 2),
    ];
    expect(compare([...before].reverse(), [...after].reverse())).toEqual(compare(before, after));
  });

  it('keeps a growing tail and a disappeared run distinct from interior changes', () => {
    const delta = compare(
      [record('build.yml', 10, 1), record('build.yml', 10, 3), record('build.yml', 11, 1)],
      [record('build.yml', 10, 1), record('build.yml', 10, 3), record('build.yml', 10, 5)],
    );
    expect(delta.entries.find((entry) => entry.runId === 10)).toMatchObject({
      sharedObservedHorizon: 3,
      filledGaps: [],
      newlyMissingAttempts: [],
      beforeTailMissingIntervals: [],
      afterTailMissingIntervals: [{ start: 4, end: 4 }],
    });
    expect(delta.entries.find((entry) => entry.runId === 11)).toMatchObject({
      change: 'disappeared',
      filledGaps: [],
      newlyMissingAttempts: [],
    });
  });

  it('preserves pending and truncated evidence without treating absent records as recovery', () => {
    const before = project([record('build.yml', 10, 1), record('build.yml', 10, 3)], true);
    const after = project([record('build.yml', 10, 1, 'in_progress')]);
    const delta = comparePipelineAttemptGapDelta({ before, after });
    expect(delta.beforeTruncated).toBe(true);
    expect(delta.afterTruncated).toBe(false);
    expect(delta.entries[0]).toMatchObject({
      beforePending: false,
      afterPending: true,
      change: 'retained',
      sharedObservedHorizon: 1,
      filledGaps: [],
      newlyMissingAttempts: [],
    });
    expect(delta.entries).toHaveLength(1);
  });

  it('rejects scope and workflow inventory mismatches', () => {
    const before = project([]);
    const otherScope = projectPipelineRunHistory({
      scope: { ...SCOPE, headSha: 'b'.repeat(40) },
      workflowIds: WORKFLOWS,
      records: [],
    });
    expect(() => comparePipelineAttemptGapDelta({ before, after: otherScope })).toThrowError(
      new PipelineRunHistoryError('invalid_scope'),
    );
    const otherInventory = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: ['other.yml'],
      records: [],
    });
    expect(() => comparePipelineAttemptGapDelta({ before, after: otherInventory })).toThrowError(
      new PipelineRunHistoryError('invalid_input'),
    );
  });
});
