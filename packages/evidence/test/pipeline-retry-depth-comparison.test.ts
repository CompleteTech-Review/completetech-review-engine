import { describe, expect, it } from 'vitest';
import {
  PipelineRunHistoryError,
  type PipelineRunHistoryRecord,
  type PipelineRunScope,
} from '../src/pipeline-run-history.js';
import { comparePipelineRetryDepth } from '../src/pipeline-retry-depth-comparison.js';

const REPOSITORY_ID = 42;
const BASELINE: PipelineRunScope = { repositoryId: REPOSITORY_ID, headSha: 'a'.repeat(40) };
const CURRENT: PipelineRunScope = { repositoryId: REPOSITORY_ID, headSha: 'b'.repeat(40) };
const WORKFLOWS = ['build.yml', 'lint.yml', 'test.yml'];

function record(
  scope: PipelineRunScope,
  workflowId: string,
  runId: number,
  attempt: number,
  conclusion: PipelineRunHistoryRecord['conclusion'] = 'success',
): PipelineRunHistoryRecord {
  return {
    ...scope,
    workflowId,
    runId,
    attempt,
    status: 'completed',
    conclusion,
  };
}

function compare(
  baselineRecords: PipelineRunHistoryRecord[],
  currentRecords: PipelineRunHistoryRecord[],
  options: { baselineTruncated?: boolean; currentTruncated?: boolean } = {},
) {
  return comparePipelineRetryDepth({
    workflowIds: WORKFLOWS,
    baseline: {
      scope: BASELINE,
      records: baselineRecords,
      ...(options.baselineTruncated !== undefined && { truncated: options.baselineTruncated }),
    },
    current: {
      scope: CURRENT,
      records: currentRecords,
      ...(options.currentTruncated !== undefined && { truncated: options.currentTruncated }),
    },
  });
}

describe('comparePipelineRetryDepth', () => {
  it('compares maximum successful fully observed attempt depth independent of record order', () => {
    const baseline = [record(BASELINE, 'build.yml', 10, 1), record(BASELINE, 'build.yml', 10, 2)];
    const current = [
      record(CURRENT, 'build.yml', 20, 3),
      record(CURRENT, 'build.yml', 20, 2),
      record(CURRENT, 'build.yml', 20, 1),
    ];
    const result = compare(baseline, current);
    expect(result.workflows[0]).toMatchObject({
      workflowId: 'build.yml',
      comparison: 'increase',
      baseline: { status: 'comparable', maximumAttempt: 2, runs: [{ runId: 10, attempt: 2 }] },
      current: { status: 'comparable', maximumAttempt: 3, runs: [{ runId: 20, attempt: 3 }] },
    });
    expect(compare([...baseline].reverse(), [...current].reverse())).toEqual(result);
  });

  it('retains all equally deep run identities and ignores a newer first-attempt success', () => {
    const result = compare(
      [
        record(BASELINE, 'build.yml', 10, 1),
        record(BASELINE, 'build.yml', 10, 2),
        record(BASELINE, 'build.yml', 10, 3),
        record(BASELINE, 'build.yml', 11, 1),
        record(BASELINE, 'build.yml', 11, 2),
        record(BASELINE, 'build.yml', 11, 3),
      ],
      [record(CURRENT, 'build.yml', 20, 1), record(CURRENT, 'build.yml', 21, 1)],
    );
    expect(result.workflows[0]).toMatchObject({
      comparison: 'decrease',
      baseline: {
        maximumAttempt: 3,
        runs: [
          { runId: 10, attempt: 3 },
          { runId: 11, attempt: 3 },
        ],
      },
      current: {
        maximumAttempt: 1,
        runs: [
          { runId: 20, attempt: 1 },
          { runId: 21, attempt: 1 },
        ],
      },
    });
  });

  it('reports unchanged depth', () => {
    const result = compare(
      [record(BASELINE, 'build.yml', 10, 1), record(BASELINE, 'build.yml', 10, 2)],
      [record(CURRENT, 'build.yml', 20, 1), record(CURRENT, 'build.yml', 20, 2)],
    );
    expect(result.workflows[0]?.comparison).toBe('unchanged');
  });

  it('withholds comparison on missing workflows, gaps, pending or unsuccessful runs, and truncation', () => {
    const result = compare(
      [record(BASELINE, 'build.yml', 10, 1), record(BASELINE, 'build.yml', 11, 1, 'failure')],
      [record(CURRENT, 'build.yml', 20, 2)],
      { currentTruncated: true },
    );
    expect(result.workflows[0]).toMatchObject({
      comparison: 'withheld',
      baseline: { status: 'unsuccessful' },
      current: { status: 'truncated' },
    });
    expect(result.workflows[1]).toMatchObject({
      comparison: 'withheld',
      baseline: { status: 'absent' },
      current: { status: 'truncated' },
    });

    const absent = compare([], []);
    expect(absent.workflows[1]).toMatchObject({
      baseline: { status: 'absent' },
      current: { status: 'absent' },
    });

    const gapped = compare(
      [record(BASELINE, 'build.yml', 10, 1)],
      [record(CURRENT, 'build.yml', 20, 1), record(CURRENT, 'build.yml', 20, 3)],
    );
    expect(gapped.workflows[0]?.current.status).toBe('gapped');

    const pending = compare(
      [record(BASELINE, 'build.yml', 10, 1)],
      [{ ...record(CURRENT, 'build.yml', 20, 1), status: 'in_progress', conclusion: null }],
    );
    expect(pending.workflows[0]?.current.status).toBe('pending');
  });

  it('deduplicates identical rows and rejects contradictory duplicates', () => {
    const row = record(BASELINE, 'build.yml', 10, 1);
    const result = compare([row, { ...row }], [record(CURRENT, 'build.yml', 20, 1)]);
    expect(result.baselineDeduplicatedCount).toBe(1);
    expect(result.workflows[0]?.comparison).toBe('unchanged');
    expect(() =>
      compare([row, { ...row, conclusion: 'failure' }], [record(CURRENT, 'build.yml', 20, 1)]),
    ).toThrowError(new PipelineRunHistoryError('conflicting_duplicate'));
  });

  it('rejects crossed repository scopes', () => {
    expect(() =>
      comparePipelineRetryDepth({
        workflowIds: WORKFLOWS,
        baseline: { scope: BASELINE, records: [] },
        current: { scope: { ...CURRENT, repositoryId: REPOSITORY_ID + 1 }, records: [] },
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_scope'));
  });
});
