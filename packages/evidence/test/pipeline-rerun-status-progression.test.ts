import { describe, expect, it } from 'vitest';
import {
  PipelineRunHistoryError,
  type PipelineRunHistoryRecord,
  type PipelineRunHistoryRequest,
  type PipelineRunScope,
} from '../src/pipeline-run-history.js';
import { comparePipelineRunStatusProgression } from '../src/pipeline-rerun-status-progression.js';

const SCOPE: PipelineRunScope = { repositoryId: 42, headSha: 'a'.repeat(40) };
const CI = '.github/workflows/ci.yml';
const DEPLOY = '.github/workflows/deploy.yml';

function record(overrides: Partial<PipelineRunHistoryRecord> = {}): PipelineRunHistoryRecord {
  return {
    ...SCOPE,
    workflowId: CI,
    runId: 1001,
    attempt: 1,
    status: 'in_progress',
    conclusion: null,
    ...overrides,
  };
}

function snapshot(
  records: readonly PipelineRunHistoryRecord[],
  overrides: Partial<PipelineRunHistoryRequest> = {},
): PipelineRunHistoryRequest {
  return { scope: SCOPE, workflowIds: [CI, DEPLOY], records, ...overrides };
}

describe('comparePipelineRunStatusProgression', () => {
  it('classifies pending changes, first completion, repeated terminal results, regressions, and conclusion changes', () => {
    const previous = snapshot([
      record({ runId: 1, status: 'queued' }),
      record({ runId: 2, status: 'in_progress' }),
      record({ runId: 3, status: 'completed', conclusion: 'success' }),
      record({ runId: 4, status: 'completed', conclusion: 'failure' }),
      record({ runId: 5, status: 'completed', conclusion: 'skipped' }),
      record({ runId: 6, status: 'completed', conclusion: 'cancelled' }),
    ]);
    const current = snapshot([
      record({ runId: 6, status: 'completed', conclusion: 'cancelled' }),
      record({ runId: 5, status: 'completed', conclusion: 'skipped' }),
      record({ runId: 4, status: 'completed', conclusion: 'success' }),
      record({ runId: 3, status: 'queued' }),
      record({ runId: 2, status: 'completed', conclusion: 'cancelled' }),
      record({ runId: 1, status: 'waiting' }),
    ]);

    expect(comparePipelineRunStatusProgression(previous, current).observations).toEqual([
      expect.objectContaining({ runId: 1, kind: 'pending_status_changed' }),
      expect.objectContaining({
        runId: 2,
        kind: 'first_completion',
        currentConclusion: 'cancelled',
      }),
      expect.objectContaining({ runId: 3, kind: 'completed_reverted_to_pending' }),
      expect.objectContaining({ runId: 4, kind: 'completed_conclusion_changed' }),
      expect.objectContaining({
        runId: 5,
        kind: 'repeated_terminal_evidence',
        currentConclusion: 'skipped',
      }),
      expect.objectContaining({
        runId: 6,
        kind: 'repeated_terminal_evidence',
        currentConclusion: 'cancelled',
      }),
    ]);
  });

  it('keeps higher attempts separate and reports successful retry after failure deterministically', () => {
    const result = comparePipelineRunStatusProgression(
      snapshot([record({ status: 'completed', conclusion: 'failure' })]),
      snapshot([
        record({ attempt: 2, status: 'completed', conclusion: 'success' }),
        record({ status: 'completed', conclusion: 'failure' }),
      ]),
    );

    expect(result.observations).toEqual([
      expect.objectContaining({
        runId: 1001,
        attempt: 1,
        kind: 'repeated_terminal_evidence',
        previousConclusion: 'failure',
      }),
    ]);
  });

  it('matches concurrent runs by workflow and run ID, independent of record order', () => {
    const before = snapshot([
      record({ runId: 200, status: 'queued' }),
      record({ runId: 100, status: 'queued' }),
    ]);
    const after = snapshot([
      record({ runId: 100, status: 'completed', conclusion: 'success' }),
      record({ runId: 200, status: 'in_progress' }),
    ]);
    const result = comparePipelineRunStatusProgression(before, after);

    expect(result.observations.map(({ runId, kind }) => [runId, kind])).toEqual([
      [100, 'first_completion'],
      [200, 'pending_status_changed'],
    ]);
  });

  it('ignores stale heads and does not pair a run reassigned to another workflow', () => {
    const result = comparePipelineRunStatusProgression(
      snapshot([record({ status: 'completed', conclusion: 'failure' })]),
      snapshot([
        record({ headSha: 'b'.repeat(40), status: 'completed', conclusion: 'success' }),
        record({ workflowId: DEPLOY, status: 'completed', conclusion: 'success' }),
      ]),
    );

    expect(result.observations).toEqual([]);
  });

  it('does not infer removals from truncated pages or from any absent record', () => {
    const previous = snapshot([record({ status: 'completed', conclusion: 'failure' })]);
    const current = snapshot([], { truncated: true });
    const result = comparePipelineRunStatusProgression(previous, current);

    expect(result.currentTruncated).toBe(true);
    expect(result.observations).toEqual([]);
  });

  it('requires matching scope and expected workflow identities', () => {
    expect(() =>
      comparePipelineRunStatusProgression(
        snapshot([]),
        snapshot([], { scope: { repositoryId: 43, headSha: SCOPE.headSha } }),
      ),
    ).toThrowError(new PipelineRunHistoryError('invalid_scope'));
    expect(() =>
      comparePipelineRunStatusProgression(snapshot([]), snapshot([], { workflowIds: [CI] })),
    ).toThrowError(new PipelineRunHistoryError('invalid_input'));
  });
});
