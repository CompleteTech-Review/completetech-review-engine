import { describe, expect, it } from 'vitest';
import {
  PipelineRunHistoryError,
  projectPipelineRunHistory,
  type PipelineRunHistoryProjection,
  type PipelineRunHistoryRecord,
  type PipelineRunScope,
} from '../src/pipeline-run-history.js';
import { assessPipelineAttemptCoverage } from '../src/pipeline-attempt-coverage.js';

const SCOPE: PipelineRunScope = {
  repositoryId: 42,
  headSha: 'a'.repeat(40),
};

const OTHER_HEAD = 'b'.repeat(40);
const CI_WORKFLOW = '.github/workflows/ci.yml';
const DEPLOY_WORKFLOW = '.github/workflows/deploy.yml';
const RELEASE_WORKFLOW = '.github/workflows/release.yml';

function makeRecord(overrides: Partial<PipelineRunHistoryRecord> = {}): PipelineRunHistoryRecord {
  return {
    repositoryId: SCOPE.repositoryId,
    headSha: SCOPE.headSha,
    workflowId: CI_WORKFLOW,
    runId: 1001,
    attempt: 1,
    status: 'completed',
    conclusion: 'success',
    ...overrides,
  };
}

describe('assessPipelineAttemptCoverage', () => {
  it('reports a missing prefix interval when observed history begins at attempt three', () => {
    const projection = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        makeRecord({ attempt: 3, status: 'completed', conclusion: 'failure' }),
        makeRecord({ attempt: 4, status: 'completed', conclusion: 'success' }),
      ],
    });

    const report = assessPipelineAttemptCoverage(projection);

    expect(report.status).toBe('completed');
    expect(report.truncated).toBe(false);
    expect(report.hasAbsentWorkflows).toBe(false);
    expect(report.hasPendingLatestAttempt).toBe(false);
    expect(report.hasAttemptGaps).toBe(true);
    expect(report.observedAttemptCount).toBe(2);
    expect(report.missingAttemptCount).toBe(2);

    const [workflow] = report.workflows;
    expect(workflow!.absent).toBe(false);
    expect(workflow!.hasPendingRun).toBe(false);
    expect(workflow!.hasAttemptGaps).toBe(true);
    expect(workflow!.observedAttemptCount).toBe(2);
    expect(workflow!.missingAttemptCount).toBe(2);

    const [run] = workflow!.runs;
    expect(run).toEqual({
      workflowId: CI_WORKFLOW,
      runId: 1001,
      state: 'completed',
      conclusion: 'success',
      latestAttempt: { attempt: 4, status: 'completed', conclusion: 'success' },
      observedAttemptCount: 2,
      highestObservedAttempt: 4,
      missingIntervals: [{ start: 1, end: 2 }],
      missingAttemptCount: 2,
      hasAttemptGaps: true,
    });
    expect(Object.keys(run!.missingIntervals[0]!).sort()).toEqual(['end', 'start']);
    expect(Object.isFrozen(report)).toBe(true);
    expect(Object.isFrozen(report.workflows)).toBe(true);
    expect(Object.isFrozen(workflow!.runs)).toBe(true);
    expect(Object.isFrozen(run!.missingIntervals)).toBe(true);
    expect(Object.isFrozen(run!.missingIntervals[0])).toBe(true);
    expect(Object.isFrozen(run!.latestAttempt)).toBe(true);
  });

  it('reports multiple interior gaps from unordered observations without overriding latest conclusion', () => {
    const projection = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        makeRecord({ attempt: 6, status: 'completed', conclusion: 'failure' }),
        makeRecord({ attempt: 1, status: 'completed', conclusion: 'success' }),
        makeRecord({ attempt: 3, status: 'completed', conclusion: 'timed_out' }),
      ],
    });

    const report = assessPipelineAttemptCoverage(projection);
    const [run] = report.workflows[0]!.runs;

    expect(run!.observedAttemptCount).toBe(3);
    expect(run!.highestObservedAttempt).toBe(6);
    expect(run!.missingIntervals).toEqual([
      { start: 2, end: 2 },
      { start: 4, end: 5 },
    ]);
    expect(run!.missingAttemptCount).toBe(3);
    expect(run!.hasAttemptGaps).toBe(true);
    expect(run!.state).toBe('completed');
    expect(run!.conclusion).toBe('failure');
    expect(run!.latestAttempt).toEqual({ attempt: 6, status: 'completed', conclusion: 'failure' });
  });

  it('reports no gaps for contiguous attempt history starting at one', () => {
    const projection = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        makeRecord({ attempt: 2, status: 'completed', conclusion: 'failure' }),
        makeRecord({ attempt: 1, status: 'completed', conclusion: 'failure' }),
        makeRecord({ attempt: 3, status: 'completed', conclusion: 'success' }),
      ],
    });

    const report = assessPipelineAttemptCoverage(projection);
    const [run] = report.workflows[0]!.runs;

    expect(report.hasAttemptGaps).toBe(false);
    expect(report.observedAttemptCount).toBe(3);
    expect(report.missingAttemptCount).toBe(0);
    expect(run!.missingIntervals).toEqual([]);
    expect(run!.missingAttemptCount).toBe(0);
    expect(run!.hasAttemptGaps).toBe(false);
  });

  it('tracks attempt counts and missing intervals independently across multiple runs of one workflow', () => {
    const projection = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        makeRecord({ runId: 1001, attempt: 1, status: 'completed', conclusion: 'failure' }),
        makeRecord({ runId: 1001, attempt: 2, status: 'completed', conclusion: 'success' }),
        makeRecord({ runId: 1002, attempt: 3, status: 'completed', conclusion: 'cancelled' }),
        makeRecord({ runId: 1002, attempt: 6, status: 'in_progress', conclusion: null }),
      ],
    });

    const report = assessPipelineAttemptCoverage(projection);
    const [workflow] = report.workflows;

    expect(report.status).toBe('pending');
    expect(report.hasPendingLatestAttempt).toBe(true);
    expect(report.hasAttemptGaps).toBe(true);
    expect(workflow!.observedAttemptCount).toBe(4);
    expect(workflow!.missingAttemptCount).toBe(4);
    expect(workflow!.runs).toHaveLength(2);

    const [run1, run2] = workflow!.runs;
    expect(run1!.runId).toBe(1001);
    expect(run1!.observedAttemptCount).toBe(2);
    expect(run1!.missingIntervals).toEqual([]);
    expect(run1!.hasAttemptGaps).toBe(false);
    expect(run1!.state).toBe('completed');
    expect(run1!.conclusion).toBe('success');

    expect(run2!.runId).toBe(1002);
    expect(run2!.observedAttemptCount).toBe(2);
    expect(run2!.missingIntervals).toEqual([
      { start: 1, end: 2 },
      { start: 4, end: 5 },
    ]);
    expect(run2!.missingAttemptCount).toBe(4);
    expect(run2!.hasAttemptGaps).toBe(true);
    expect(run2!.state).toBe('pending');
    expect(run2!.conclusion).toBeNull();
  });

  it('computes intervals for huge safe ordinals without iterating to the largest attempt', () => {
    const maxSafe = Number.MAX_SAFE_INTEGER;
    const projection = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        makeRecord({ attempt: maxSafe - 2, status: 'completed', conclusion: 'failure' }),
        makeRecord({ attempt: maxSafe, status: 'completed', conclusion: 'success' }),
      ],
    });

    const report = assessPipelineAttemptCoverage(projection);
    const [run] = report.workflows[0]!.runs;

    expect(run!.observedAttemptCount).toBe(2);
    expect(run!.highestObservedAttempt).toBe(maxSafe);
    expect(run!.missingIntervals).toEqual([
      { start: 1, end: maxSafe - 3 },
      { start: maxSafe - 1, end: maxSafe - 1 },
    ]);
    expect(run!.missingAttemptCount).toBe(maxSafe - 2);
    expect(Number.isSafeInteger(run!.missingAttemptCount)).toBe(true);
    expect(run!.conclusion).toBe('success');
  });

  it('deduplicates exact replays through the real normalizer without double counting', () => {
    const first = makeRecord({ attempt: 3, status: 'completed', conclusion: 'success' });
    const projection = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [first, { ...first }, { ...first }],
    });

    expect(projection.deduplicatedCount).toBe(2);
    const report = assessPipelineAttemptCoverage(projection);
    const [run] = report.workflows[0]!.runs;

    expect(run!.observedAttemptCount).toBe(1);
    expect(run!.missingIntervals).toEqual([{ start: 1, end: 2 }]);
    expect(run!.missingAttemptCount).toBe(2);
  });

  it('ignores unrelated heads and unrelated workflows through the real normalizer', () => {
    const projection = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW, DEPLOY_WORKFLOW],
      records: [
        makeRecord({ workflowId: CI_WORKFLOW, runId: 1001, attempt: 1, headSha: OTHER_HEAD }),
        makeRecord({ workflowId: CI_WORKFLOW, runId: 1001, attempt: 2, headSha: OTHER_HEAD }),
        makeRecord({
          workflowId: CI_WORKFLOW,
          runId: 1001,
          attempt: 3,
          status: 'completed',
          conclusion: 'success',
        }),
        makeRecord({
          workflowId: RELEASE_WORKFLOW,
          runId: 2001,
          attempt: 1,
          status: 'completed',
          conclusion: 'success',
        }),
      ],
    });

    expect(projection.ignoredOtherHeadCount).toBe(2);
    expect(projection.ignoredUnrelatedWorkflowCount).toBe(1);

    const report = assessPipelineAttemptCoverage(projection);
    expect(report.hasAbsentWorkflows).toBe(true);
    expect(report.hasAttemptGaps).toBe(true);

    const ci = report.workflows.find((w) => w.workflowId === CI_WORKFLOW)!;
    const deploy = report.workflows.find((w) => w.workflowId === DEPLOY_WORKFLOW)!;

    expect(ci.absent).toBe(false);
    expect(ci.runs[0]!.missingIntervals).toEqual([{ start: 1, end: 2 }]);
    expect(deploy.absent).toBe(true);
    expect(deploy.runs).toEqual([]);
  });

  it('keeps truncation, absent workflows, pending latest attempts, and gaps visible independently', () => {
    const projection = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW, DEPLOY_WORKFLOW],
      records: [
        makeRecord({
          workflowId: CI_WORKFLOW,
          runId: 1001,
          attempt: 2,
          status: 'waiting',
          conclusion: null,
        }),
      ],
      truncated: true,
    });

    const report = assessPipelineAttemptCoverage(projection);

    expect(report.status).toBe('incomplete');
    expect(report.truncated).toBe(true);
    expect(report.hasAbsentWorkflows).toBe(true);
    expect(report.hasPendingLatestAttempt).toBe(true);
    expect(report.hasAttemptGaps).toBe(true);

    const ci = report.workflows.find((w) => w.workflowId === CI_WORKFLOW)!;
    const deploy = report.workflows.find((w) => w.workflowId === DEPLOY_WORKFLOW)!;

    expect(ci.status).toBe('incomplete');
    expect(ci.absent).toBe(false);
    expect(ci.hasPendingRun).toBe(true);
    expect(ci.hasAttemptGaps).toBe(true);
    expect(ci.runs[0]!.state).toBe('pending');
    expect(ci.runs[0]!.conclusion).toBeNull();
    expect(ci.runs[0]!.missingIntervals).toEqual([{ start: 1, end: 1 }]);

    expect(deploy.status).toBe('incomplete');
    expect(deploy.absent).toBe(true);
    expect(deploy.hasPendingRun).toBe(false);
    expect(deploy.hasAttemptGaps).toBe(false);
    expect(deploy.observedAttemptCount).toBe(0);
    expect(deploy.missingAttemptCount).toBe(0);
  });

  it('rejects malformed projections and duplicate attempt ordinals within a run', () => {
    expect(() =>
      assessPipelineAttemptCoverage(null as unknown as PipelineRunHistoryProjection),
    ).toThrowError(new PipelineRunHistoryError('invalid_input'));

    const valid = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [makeRecord({ attempt: 1 })],
    });

    expect(() =>
      assessPipelineAttemptCoverage({
        ...valid,
        workflows: [
          {
            ...valid.workflows[0]!,
            runs: [
              {
                ...valid.workflows[0]!.runs[0]!,
                attempts: [
                  { attempt: 1, status: 'completed', conclusion: 'failure' },
                  { attempt: 1, status: 'completed', conclusion: 'success' },
                ],
              },
            ],
          },
        ],
      }),
    ).toThrowError(new PipelineRunHistoryError('conflicting_duplicate'));

    expect(() =>
      assessPipelineAttemptCoverage({
        ...valid,
        workflows: [
          {
            ...valid.workflows[0]!,
            runs: [
              {
                ...valid.workflows[0]!.runs[0]!,
                attempts: [],
              },
            ],
          },
        ],
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_input'));
  });
});
