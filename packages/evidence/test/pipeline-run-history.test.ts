import { describe, expect, it } from 'vitest';
import {
  PIPELINE_RUN_HISTORY_MAX_RECORDS,
  PIPELINE_RUN_HISTORY_MAX_WORKFLOWS,
  PipelineRunHistoryError,
  projectPipelineRunHistory,
  type PipelineRunHistoryRecord,
  type PipelineRunScope,
} from '../src/pipeline-run-history.js';

const SCOPE: PipelineRunScope = {
  repositoryId: 42,
  headSha: 'a'.repeat(40),
};

const OTHER_HEAD = 'b'.repeat(40);

function makeRecord(overrides: Partial<PipelineRunHistoryRecord> = {}): PipelineRunHistoryRecord {
  return {
    repositoryId: SCOPE.repositoryId,
    headSha: SCOPE.headSha,
    workflowId: '.github/workflows/ci.yml',
    runId: 1001,
    attempt: 1,
    status: 'completed',
    conclusion: 'success',
    ...overrides,
  };
}

describe('projectPipelineRunHistory', () => {
  it('returns missing when no matching runs exist and input is not truncated', () => {
    const result = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: ['.github/workflows/ci.yml'],
      records: [],
    });

    expect(result.status).toBe('missing');
    expect(result.truncated).toBe(false);
    expect(result.workflows).toEqual([
      { workflowId: '.github/workflows/ci.yml', status: 'missing', runs: [] },
    ]);
    expect(result.deduplicatedCount).toBe(0);
    expect(result.ignoredOtherHeadCount).toBe(0);
    expect(result.ignoredUnrelatedWorkflowCount).toBe(0);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.workflows)).toBe(true);
  });

  it('orders unordered retries and preserves earlier attempts while identifying the latest', () => {
    const result = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: ['.github/workflows/ci.yml'],
      records: [
        makeRecord({ attempt: 3, status: 'completed', conclusion: 'success' }),
        makeRecord({ attempt: 1, status: 'completed', conclusion: 'failure' }),
        makeRecord({ attempt: 2, status: 'completed', conclusion: 'timed_out' }),
      ],
    });

    expect(result.status).toBe('completed');
    const [run] = result.workflows[0]!.runs;
    expect(run).toEqual({
      workflowId: '.github/workflows/ci.yml',
      runId: 1001,
      state: 'completed',
      conclusion: 'success',
      latestAttempt: { attempt: 3, status: 'completed', conclusion: 'success' },
      attempts: [
        { attempt: 1, status: 'completed', conclusion: 'failure' },
        { attempt: 2, status: 'completed', conclusion: 'timed_out' },
        { attempt: 3, status: 'completed', conclusion: 'success' },
      ],
    });
  });

  it('treats exact duplicate replay as idempotent and counts deduplicated records', () => {
    const record = makeRecord({ attempt: 1, status: 'completed', conclusion: 'success' });
    const result = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: ['.github/workflows/ci.yml'],
      records: [record, { ...record }, { ...record }],
    });

    expect(result.status).toBe('completed');
    expect(result.deduplicatedCount).toBe(2);
    expect(result.workflows[0]!.runs[0]!.attempts).toHaveLength(1);
  });

  it('keeps an unfinished rerun after an earlier success pending while preserving the success', () => {
    const result = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: ['.github/workflows/ci.yml'],
      records: [
        makeRecord({ attempt: 1, status: 'completed', conclusion: 'success' }),
        makeRecord({ attempt: 2, status: 'in_progress', conclusion: null }),
      ],
    });

    expect(result.status).toBe('pending');
    expect(result.workflows[0]!.status).toBe('pending');
    const [run] = result.workflows[0]!.runs;
    expect(run!.state).toBe('pending');
    expect(run!.conclusion).toBeNull();
    expect(run!.latestAttempt).toEqual({
      attempt: 2,
      status: 'in_progress',
      conclusion: null,
    });
    expect(run!.attempts).toEqual([
      { attempt: 1, status: 'completed', conclusion: 'success' },
      { attempt: 2, status: 'in_progress', conclusion: null },
    ]);
  });

  it('ignores unrelated workflows without letting them satisfy expected workflows', () => {
    const result = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: ['.github/workflows/ci.yml'],
      records: [
        makeRecord({
          workflowId: '.github/workflows/release.yml',
          runId: 2001,
          status: 'completed',
          conclusion: 'success',
        }),
      ],
    });

    expect(result.status).toBe('missing');
    expect(result.ignoredUnrelatedWorkflowCount).toBe(1);
    expect(result.workflows).toEqual([
      { workflowId: '.github/workflows/ci.yml', status: 'missing', runs: [] },
    ]);
  });

  it('marks truncated input as incomplete even when expected workflows have completed runs', () => {
    const withRuns = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: ['.github/workflows/ci.yml'],
      records: [makeRecord()],
      truncated: true,
    });

    expect(withRuns.status).toBe('incomplete');
    expect(withRuns.truncated).toBe(true);
    expect(withRuns.workflows[0]!.status).toBe('incomplete');
    expect(withRuns.workflows[0]!.runs).toHaveLength(1);

    const withoutRuns = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: ['.github/workflows/ci.yml'],
      records: [],
      truncated: true,
    });

    expect(withoutRuns.status).toBe('incomplete');
    expect(withoutRuns.workflows[0]!.status).toBe('incomplete');
  });

  it('distinguishes incomplete history when only some expected workflows have runs', () => {
    const result = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: ['.github/workflows/ci.yml', '.github/workflows/deploy.yml'],
      records: [makeRecord({ workflowId: '.github/workflows/ci.yml' })],
    });

    expect(result.status).toBe('incomplete');
    expect(result.workflows.map((w) => [w.workflowId, w.status])).toEqual([
      ['.github/workflows/ci.yml', 'completed'],
      ['.github/workflows/deploy.yml', 'missing'],
    ]);
  });

  it('rejects contradictory duplicates for the same run and attempt', () => {
    expect(() =>
      projectPipelineRunHistory({
        scope: SCOPE,
        workflowIds: ['.github/workflows/ci.yml'],
        records: [
          makeRecord({ attempt: 1, status: 'completed', conclusion: 'success' }),
          makeRecord({ attempt: 1, status: 'completed', conclusion: 'failure' }),
        ],
      }),
    ).toThrowError(new PipelineRunHistoryError('conflicting_duplicate'));

    expect(() =>
      projectPipelineRunHistory({
        scope: SCOPE,
        workflowIds: ['.github/workflows/ci.yml'],
        records: [
          makeRecord({ attempt: 1, status: 'in_progress', conclusion: null }),
          makeRecord({ attempt: 1, status: 'completed', conclusion: 'success' }),
        ],
      }),
    ).toThrowError(new PipelineRunHistoryError('conflicting_duplicate'));
  });

  it('rejects a run ID reused across different workflows', () => {
    expect(() =>
      projectPipelineRunHistory({
        scope: SCOPE,
        workflowIds: ['.github/workflows/ci.yml', '.github/workflows/deploy.yml'],
        records: [
          makeRecord({ workflowId: '.github/workflows/ci.yml', runId: 500, attempt: 1 }),
          makeRecord({ workflowId: '.github/workflows/deploy.yml', runId: 500, attempt: 1 }),
        ],
      }),
    ).toThrowError(new PipelineRunHistoryError('conflicting_duplicate'));
  });

  it('rejects records from another repository', () => {
    expect(() =>
      projectPipelineRunHistory({
        scope: SCOPE,
        workflowIds: ['.github/workflows/ci.yml'],
        records: [makeRecord({ repositoryId: SCOPE.repositoryId + 1 })],
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_scope'));
  });

  it('ignores records from another head so they cannot supply current evidence', () => {
    const result = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: ['.github/workflows/ci.yml'],
      records: [makeRecord({ headSha: OTHER_HEAD, status: 'completed', conclusion: 'success' })],
    });

    expect(result.status).toBe('missing');
    expect(result.ignoredOtherHeadCount).toBe(1);
    expect(result.workflows[0]!.runs).toEqual([]);
  });

  it('validates status/conclusion pairing, bounds, and identifiers', () => {
    expect(() =>
      projectPipelineRunHistory({
        scope: SCOPE,
        workflowIds: ['.github/workflows/ci.yml'],
        records: [makeRecord({ status: 'completed', conclusion: null })],
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_input'));

    expect(() =>
      projectPipelineRunHistory({
        scope: SCOPE,
        workflowIds: ['.github/workflows/ci.yml'],
        records: [makeRecord({ status: 'queued', conclusion: 'success' })],
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_input'));

    expect(() =>
      projectPipelineRunHistory({
        scope: { repositoryId: 0, headSha: SCOPE.headSha },
        workflowIds: ['.github/workflows/ci.yml'],
        records: [],
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_scope'));

    expect(() =>
      projectPipelineRunHistory({
        scope: { repositoryId: 42, headSha: 'not-a-sha' },
        workflowIds: ['.github/workflows/ci.yml'],
        records: [],
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_scope'));

    expect(() =>
      projectPipelineRunHistory({
        scope: SCOPE,
        workflowIds: [],
        records: [],
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_input'));

    expect(() =>
      projectPipelineRunHistory({
        scope: SCOPE,
        workflowIds: Array.from(
          { length: PIPELINE_RUN_HISTORY_MAX_WORKFLOWS + 1 },
          (_, index) => `.github/workflows/w${index}.yml`,
        ),
        records: [],
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_input'));

    expect(() =>
      projectPipelineRunHistory({
        scope: SCOPE,
        workflowIds: ['.github/workflows/ci.yml'],
        records: Array.from({ length: PIPELINE_RUN_HISTORY_MAX_RECORDS + 1 }, (_, index) =>
          makeRecord({ runId: index + 1 }),
        ),
      }),
    ).toThrowError(new PipelineRunHistoryError('size_limit'));

    expect(() =>
      projectPipelineRunHistory({
        scope: SCOPE,
        workflowIds: ['.github/workflows/bad\n.yml'],
        records: [],
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_input'));
  });
});
