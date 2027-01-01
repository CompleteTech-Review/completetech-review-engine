import { describe, expect, it } from 'vitest';
import {
  PipelineRunHistoryError,
  type PipelineRunHistoryRecord,
  type PipelineRunScope,
} from '../src/pipeline-run-history.js';
import { comparePipelineRunHistorySnapshots } from '../src/pipeline-history-snapshot-continuity.js';

const SCOPE: PipelineRunScope = {
  repositoryId: 42,
  headSha: 'a'.repeat(40),
};
const CI = '.github/workflows/ci.yml';
const DEPLOY = '.github/workflows/deploy.yml';

function record(overrides: Partial<PipelineRunHistoryRecord> = {}): PipelineRunHistoryRecord {
  return {
    ...SCOPE,
    workflowId: CI,
    runId: 1001,
    attempt: 1,
    status: 'completed',
    conclusion: 'success',
    ...overrides,
  };
}

function compare(
  previousRecords: readonly PipelineRunHistoryRecord[],
  currentRecords: readonly PipelineRunHistoryRecord[],
  currentTruncated = false,
  workflowIds = [CI],
) {
  return comparePipelineRunHistorySnapshots({
    previous: { scope: SCOPE, workflowIds, records: previousRecords },
    current: { scope: SCOPE, workflowIds, records: currentRecords, truncated: currentTruncated },
  });
}

describe('comparePipelineRunHistorySnapshots', () => {
  it('finds changed and missing completed attempts even when a later success masks them', () => {
    const result = compare(
      [
        record({ runId: 1001, attempt: 1, conclusion: 'failure' }),
        record({ runId: 1001, attempt: 2, conclusion: 'success' }),
        record({ runId: 1002, attempt: 1, conclusion: 'timed_out' }),
        record({ runId: 1002, attempt: 3, conclusion: 'success' }),
      ],
      [
        record({ runId: 1001, attempt: 1, conclusion: 'cancelled' }),
        record({ runId: 1001, attempt: 2, conclusion: 'success' }),
        record({ runId: 1002, attempt: 3, conclusion: 'success' }),
      ],
    );

    expect(result.changes).toEqual([
      {
        kind: 'completed_attempt_conclusion_changed',
        workflowId: CI,
        runId: 1001,
        attempt: 1,
        previousConclusion: 'failure',
        currentConclusion: 'cancelled',
      },
      {
        kind: 'completed_attempt_disappeared',
        workflowId: CI,
        runId: 1002,
        attempt: 1,
        previousConclusion: 'timed_out',
        currentConclusion: null,
      },
    ]);
  });

  it('uses projection ordering when pages are flattened in different orders', () => {
    const result = compare(
      [record({ attempt: 2, conclusion: 'failure' }), record({ attempt: 1 })],
      [record({ attempt: 1 }), record({ attempt: 2, conclusion: 'failure' })],
    );
    expect(result.changes).toEqual([]);
  });

  it('does not make absence claims from a truncated refresh', () => {
    const result = compare([record()], [], true);
    expect(result.current.truncated).toBe(true);
    expect(result.changes).toEqual([]);
  });

  it('reports conclusion changes visible in a truncated refresh', () => {
    const result = compare([record()], [record({ conclusion: 'failure' })], true);
    expect(result.changes.map((change) => change.kind)).toEqual([
      'completed_attempt_conclusion_changed',
    ]);
  });

  it('does not report a pending attempt as a changed completed attempt', () => {
    const result = compare([record()], [record({ status: 'in_progress', conclusion: null })]);
    expect(result.changes).toEqual([]);
  });

  it('ignores stale-head records through each independent projection', () => {
    const result = compare([record()], [record({ headSha: 'b'.repeat(40) })]);
    expect(result.current.ignoredOtherHeadCount).toBe(1);
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]!.kind).toBe('completed_attempt_disappeared');
  });

  it('accepts identical duplicates in either observation', () => {
    const row = record();
    const result = compare([row, { ...row }], [row, { ...row }]);
    expect(result.previous.deduplicatedCount).toBe(1);
    expect(result.current.deduplicatedCount).toBe(1);
    expect(result.changes).toEqual([]);
  });

  it('rejects conflicting workflow reuse within either observation', () => {
    expect(() =>
      compare(
        [record({ workflowId: CI, runId: 7 }), record({ workflowId: DEPLOY, runId: 7 })],
        [],
        false,
        [CI, DEPLOY],
      ),
    ).toThrowError(new PipelineRunHistoryError('conflicting_duplicate'));
  });

  it('keeps missing middle attempts distinct from later attempts', () => {
    const result = compare(
      [
        record({ attempt: 1 }),
        record({ attempt: 2, conclusion: 'failure' }),
        record({ attempt: 3 }),
      ],
      [record({ attempt: 1 }), record({ attempt: 3 })],
    );
    expect(result.changes).toMatchObject([
      { kind: 'completed_attempt_disappeared', workflowId: CI, runId: 1001, attempt: 2 },
    ]);
  });

  it('rejects snapshots for different repositories, heads, or expected workflows', () => {
    const request = { scope: SCOPE, workflowIds: [CI], records: [] };
    expect(() =>
      comparePipelineRunHistorySnapshots({
        previous: request,
        current: { ...request, scope: { ...SCOPE, repositoryId: 43 } },
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_scope'));
    expect(() =>
      comparePipelineRunHistorySnapshots({
        previous: request,
        current: { ...request, scope: { ...SCOPE, headSha: 'b'.repeat(40) } },
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_scope'));
    expect(() =>
      comparePipelineRunHistorySnapshots({
        previous: request,
        current: { ...request, workflowIds: [DEPLOY] },
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_input'));
  });
});
