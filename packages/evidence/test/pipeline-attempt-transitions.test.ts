import { describe, expect, it } from 'vitest';
import {
  PipelineRunHistoryError,
  type PipelineRunHistoryRecord,
} from '../src/pipeline-run-history.js';
import { projectPipelineAttemptTransitions } from '../src/pipeline-attempt-transitions.js';

const SCOPE = { repositoryId: 42, headSha: 'a'.repeat(40) };
const WORKFLOW = '.github/workflows/ci.yml';

function record(overrides: Partial<PipelineRunHistoryRecord> = {}): PipelineRunHistoryRecord {
  return {
    ...SCOPE,
    workflowId: WORKFLOW,
    runId: 1001,
    attempt: 1,
    status: 'completed',
    conclusion: 'failure',
    ...overrides,
  };
}

describe('projectPipelineAttemptTransitions', () => {
  it('orders attempts numerically and confirms recovery only after a later success', () => {
    const result = projectPipelineAttemptTransitions({
      scope: SCOPE,
      workflowIds: [WORKFLOW],
      records: [
        record({ attempt: 3, conclusion: 'success' }),
        record({ attempt: 1, conclusion: 'failure' }),
        record({ attempt: 2, conclusion: 'timed_out' }),
      ],
    });

    expect(result.runs[0]).toMatchObject({
      runId: 1001,
      workflowId: WORKFLOW,
      latestAttempt: { attempt: 3, status: 'completed', conclusion: 'success' },
      recovery: 'recovered',
      partial: false,
    });
    expect(result.runs[0]!.attempts.map(({ attempt }) => attempt)).toEqual([1, 2, 3]);
  });

  it('deduplicates identical rows and marks missing attempt numbers as partial', () => {
    const first = record({ attempt: 1 });
    const result = projectPipelineAttemptTransitions({
      scope: SCOPE,
      workflowIds: [WORKFLOW],
      records: [first, { ...first }, record({ attempt: 3, conclusion: 'success' })],
    });

    expect(result.deduplicatedCount).toBe(1);
    expect(result.runs[0]).toMatchObject({ recovery: 'recovered', partial: true });
  });

  it('keeps an unfinished retry pending and preserves its latest status', () => {
    const result = projectPipelineAttemptTransitions({
      scope: SCOPE,
      workflowIds: [WORKFLOW],
      records: [record(), record({ attempt: 2, status: 'in_progress', conclusion: null })],
    });

    expect(result.runs[0]).toMatchObject({
      latestAttempt: { attempt: 2, status: 'in_progress', conclusion: null },
      recovery: 'pending',
    });
  });

  it('does not infer recovery from an unrelated run, workflow, or head', () => {
    const result = projectPipelineAttemptTransitions({
      scope: SCOPE,
      workflowIds: [WORKFLOW],
      records: [
        record({ runId: 1 }),
        record({ runId: 2, conclusion: 'success' }),
        record({
          runId: 1,
          workflowId: '.github/workflows/release.yml',
          attempt: 2,
          conclusion: 'success',
        }),
        record({ runId: 1, headSha: 'b'.repeat(40), attempt: 2, conclusion: 'success' }),
      ],
    });

    expect(result.runs).toHaveLength(2);
    expect(result.runs.find(({ runId }) => runId === 1)?.recovery).toBe('not_recovered');
    expect(result.runs.find(({ runId }) => runId === 2)?.recovery).toBe('not_applicable');
    expect(result.ignoredOtherHeadCount).toBe(1);
    expect(result.ignoredUnrelatedWorkflowCount).toBe(1);
  });

  it('does not call a skipped attempt a failure and reports a failed retry', () => {
    const skipped = projectPipelineAttemptTransitions({
      scope: SCOPE,
      workflowIds: [WORKFLOW],
      records: [record({ conclusion: 'skipped' }), record({ attempt: 2, conclusion: 'success' })],
    });
    const failedRetry = projectPipelineAttemptTransitions({
      scope: SCOPE,
      workflowIds: [WORKFLOW],
      records: [record(), record({ attempt: 2, conclusion: 'failure' })],
    });

    expect(skipped.runs[0]!.recovery).toBe('not_applicable');
    expect(failedRetry.runs[0]!.recovery).toBe('not_recovered');
  });

  it('reuses history scope and conflict validation', () => {
    expect(() =>
      projectPipelineAttemptTransitions({
        scope: SCOPE,
        workflowIds: [WORKFLOW],
        records: [record({ repositoryId: 43 })],
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_scope'));
    expect(() =>
      projectPipelineAttemptTransitions({
        scope: SCOPE,
        workflowIds: [WORKFLOW],
        records: [record(), record({ conclusion: 'success' })],
      }),
    ).toThrowError(new PipelineRunHistoryError('conflicting_duplicate'));
  });
});
