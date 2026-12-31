import { describe, expect, it } from 'vitest';
import {
  PIPELINE_RUN_HISTORY_MAX_RECORDS,
  PIPELINE_RUN_HISTORY_MAX_WORKFLOWS,
  PipelineRunHistoryError,
  projectPipelineRunHistory,
  type PipelineRunHistoryProjection,
  type PipelineRunHistoryRecord,
  type PipelineRunScope,
} from '../src/pipeline-run-history.js';
import {
  readPipelineRunHistoryPages,
  type PipelineRunHistoryPage,
} from '../src/pipeline-history-pages.js';
import { checkPipelineAttemptGaps } from '../src/pipeline-attempt-gaps.js';

const SCOPE: PipelineRunScope = { repositoryId: 42, headSha: 'a'.repeat(40) };
const OTHER_HEAD = 'b'.repeat(40);
const CI_WORKFLOW = '.github/workflows/ci.yml';
const DEPLOY_WORKFLOW = '.github/workflows/deploy.yml';

function record(overrides: Partial<PipelineRunHistoryRecord> = {}): PipelineRunHistoryRecord {
  return {
    ...SCOPE,
    workflowId: CI_WORKFLOW,
    runId: 1001,
    attempt: 1,
    status: 'completed',
    conclusion: 'success',
    ...overrides,
  };
}

function page(
  records: readonly PipelineRunHistoryRecord[],
  nextCursor: string | null,
  complete: boolean,
): PipelineRunHistoryPage {
  return { scope: SCOPE, records, nextCursor, complete };
}

describe('checkPipelineAttemptGaps', () => {
  it('reports no_runs for a complete empty projection and truncated for a truncated empty one', () => {
    const emptyProjection = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [],
    });
    const emptyReport = checkPipelineAttemptGaps(emptyProjection);

    expect(emptyReport.status).toBe('no_runs');
    expect(emptyReport.projectionStatus).toBe('missing');
    expect(emptyReport.truncated).toBe(false);
    expect(emptyReport.observedRunCount).toBe(0);
    expect(emptyReport.observedAttemptCount).toBe(0);
    expect(emptyReport.runsWithGapsCount).toBe(0);
    expect(emptyReport.totalGapRangeCount).toBe(0);
    expect(emptyReport.workflows).toEqual([
      {
        workflowId: CI_WORKFLOW,
        projectionStatus: 'missing',
        status: 'no_runs',
        runs: [],
        observedAttemptCount: 0,
        runsWithGapsCount: 0,
        gapRangeCount: 0,
      },
    ]);
    expect(Object.isFrozen(emptyReport)).toBe(true);
    expect(Object.isFrozen(emptyReport.workflows)).toBe(true);

    const truncatedEmpty = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [],
      truncated: true,
    });
    const truncatedReport = checkPipelineAttemptGaps(truncatedEmpty);

    expect(truncatedReport.status).toBe('truncated');
    expect(truncatedReport.truncated).toBe(true);
    expect(truncatedReport.workflows[0]!.status).toBe('truncated');
  });

  it('summarizes contiguous retries without false gaps while retaining latest state', () => {
    const projection = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        record({ attempt: 2, status: 'completed', conclusion: 'success' }),
        record({ attempt: 1, status: 'completed', conclusion: 'failure' }),
      ],
    });

    const report = checkPipelineAttemptGaps(projection);

    expect(report.status).toBe('contiguous');
    expect(report.runsWithGapsCount).toBe(0);
    expect(report.totalGapRangeCount).toBe(0);
    expect(report.observedRunCount).toBe(1);
    expect(report.observedAttemptCount).toBe(2);

    const [run] = report.workflows[0]!.runs;
    expect(run).toEqual({
      workflowId: CI_WORKFLOW,
      runId: 1001,
      latestState: 'completed',
      latestConclusion: 'success',
      latestAttempt: { attempt: 2, status: 'completed', conclusion: 'success' },
      observedAttempts: [
        { attempt: 1, status: 'completed', conclusion: 'failure' },
        { attempt: 2, status: 'completed', conclusion: 'success' },
      ],
      observedAttemptCount: 2,
      firstObservedAttempt: 1,
      lastObservedAttempt: 2,
      leadingGap: null,
      interiorGaps: [],
      missingAttemptCount: 0,
      truncated: false,
      status: 'contiguous',
    });
    expect(Object.isFrozen(run)).toBe(true);
    expect(Object.isFrozen(run!.latestAttempt)).toBe(true);
    expect(Object.isFrozen(run!.observedAttempts)).toBe(true);
    expect(Object.isFrozen(run!.interiorGaps)).toBe(true);
  });

  it('reports compact interior gaps across out-of-order pages with overlapping duplicates', async () => {
    const projection = await readPipelineRunHistoryPages({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      readPage: async (cursor) => {
        if (cursor === null) {
          return page(
            [
              record({ attempt: 6, status: 'completed', conclusion: 'success' }),
              record({ attempt: 1, status: 'completed', conclusion: 'failure' }),
            ],
            'p2',
            false,
          );
        }
        if (cursor === 'p2') {
          return page(
            [
              record({ attempt: 4, status: 'completed', conclusion: 'cancelled' }),
              record({ attempt: 1, status: 'completed', conclusion: 'failure' }),
            ],
            'p3',
            false,
          );
        }
        return page(
          [
            record({ attempt: 6, status: 'completed', conclusion: 'success' }),
            record({ attempt: 7, status: 'in_progress', conclusion: null }),
          ],
          null,
          true,
        );
      },
    });

    const report = checkPipelineAttemptGaps(projection);

    expect(projection.deduplicatedCount).toBe(2);
    expect(report.status).toBe('gap_observed');
    expect(report.observedAttemptCount).toBe(4);
    expect(report.runsWithGapsCount).toBe(1);
    expect(report.totalGapRangeCount).toBe(2);

    const [run] = report.workflows[0]!.runs;
    expect(run!.latestState).toBe('pending');
    expect(run!.latestConclusion).toBeNull();
    expect(run!.latestAttempt).toEqual({
      attempt: 7,
      status: 'in_progress',
      conclusion: null,
    });
    expect(run!.leadingGap).toBeNull();
    expect(run!.interiorGaps).toEqual([
      { startAttempt: 2, endAttempt: 3, missingCount: 2 },
      { startAttempt: 5, endAttempt: 5, missingCount: 1 },
    ]);
    expect(run!.missingAttemptCount).toBe(3);
    expect(run!.status).toBe('gap_observed');
  });

  it('prevents unrelated heads from filling a missing attempt in the scoped head', async () => {
    const projection = await readPipelineRunHistoryPages({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      readPage: async (cursor) =>
        cursor === null
          ? page(
              [
                record({ attempt: 1, conclusion: 'failure' }),
                record({ attempt: 2, headSha: OTHER_HEAD, conclusion: 'success' }),
              ],
              'p2',
              false,
            )
          : page([record({ attempt: 3, conclusion: 'success' })], null, true),
    });

    const report = checkPipelineAttemptGaps(projection);

    expect(projection.ignoredOtherHeadCount).toBe(1);
    expect(report.status).toBe('gap_observed');
    const [run] = report.workflows[0]!.runs;
    expect(run!.latestState).toBe('completed');
    expect(run!.latestConclusion).toBe('success');
    expect(run!.interiorGaps).toEqual([{ startAttempt: 2, endAttempt: 2, missingCount: 1 }]);
    expect(run!.observedAttempts.map(({ attempt }) => attempt)).toEqual([1, 3]);
  });

  it('tracks gaps independently for two runs sharing the same attempt numbers', async () => {
    const projection = await readPipelineRunHistoryPages({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW, DEPLOY_WORKFLOW],
      readPage: async (cursor) =>
        cursor === null
          ? page(
              [
                record({ workflowId: CI_WORKFLOW, runId: 1001, attempt: 1, conclusion: 'failure' }),
                record({
                  workflowId: DEPLOY_WORKFLOW,
                  runId: 2002,
                  attempt: 1,
                  conclusion: 'failure',
                }),
                record({
                  workflowId: DEPLOY_WORKFLOW,
                  runId: 2002,
                  attempt: 2,
                  conclusion: 'cancelled',
                }),
              ],
              'p2',
              false,
            )
          : page(
              [
                record({ workflowId: CI_WORKFLOW, runId: 1001, attempt: 3, conclusion: 'success' }),
                record({
                  workflowId: DEPLOY_WORKFLOW,
                  runId: 2002,
                  attempt: 3,
                  conclusion: 'success',
                }),
              ],
              null,
              true,
            ),
    });

    const report = checkPipelineAttemptGaps(projection);

    expect(report.status).toBe('gap_observed');
    expect(report.observedRunCount).toBe(2);
    expect(report.observedAttemptCount).toBe(5);
    expect(report.runsWithGapsCount).toBe(1);
    expect(report.totalGapRangeCount).toBe(1);

    const ci = report.workflows.find((w) => w.workflowId === CI_WORKFLOW)!;
    const deploy = report.workflows.find((w) => w.workflowId === DEPLOY_WORKFLOW)!;

    expect(ci.status).toBe('gap_observed');
    expect(ci.runs[0]!.interiorGaps).toEqual([{ startAttempt: 2, endAttempt: 2, missingCount: 1 }]);
    expect(ci.runs[0]!.latestConclusion).toBe('success');

    expect(deploy.status).toBe('contiguous');
    expect(deploy.runs[0]!.interiorGaps).toEqual([]);
    expect(deploy.runs[0]!.missingAttemptCount).toBe(0);
    expect(deploy.runs[0]!.latestConclusion).toBe('success');
  });

  it('captures leading gaps when the earliest observed attempt is greater than 1', () => {
    const projection = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        record({ attempt: 3, conclusion: 'failure' }),
        record({ attempt: 5, conclusion: 'success' }),
      ],
    });

    const report = checkPipelineAttemptGaps(projection);
    const [run] = report.workflows[0]!.runs;

    expect(report.status).toBe('gap_observed');
    expect(run!.firstObservedAttempt).toBe(3);
    expect(run!.lastObservedAttempt).toBe(5);
    expect(run!.leadingGap).toEqual({ startAttempt: 1, endAttempt: 2, missingCount: 2 });
    expect(run!.interiorGaps).toEqual([{ startAttempt: 4, endAttempt: 4, missingCount: 1 }]);
    expect(run!.missingAttemptCount).toBe(3);
    expect(run!.status).toBe('gap_observed');
    expect(report.totalGapRangeCount).toBe(2);
  });

  it('distinguishes truncated inventories from non-truncated gaps', async () => {
    const truncatedNoGaps = await readPipelineRunHistoryPages({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      readPage: async () => page([record({ attempt: 1 }), record({ attempt: 2 })], null, false),
    });
    const noGapReport = checkPipelineAttemptGaps(truncatedNoGaps);

    expect(noGapReport.truncated).toBe(true);
    expect(noGapReport.status).toBe('truncated');
    expect(noGapReport.workflows[0]!.status).toBe('truncated');
    expect(noGapReport.workflows[0]!.runs[0]!.status).toBe('truncated');

    const truncatedWithGaps = await readPipelineRunHistoryPages({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      readPage: async (cursor) => {
        if (cursor === null) {
          return page(
            [record({ attempt: 1, conclusion: 'failure' }), record({ attempt: 3 })],
            'next',
            false,
          );
        }
        throw new Error('offline reader failure');
      },
    });
    const gapReport = checkPipelineAttemptGaps(truncatedWithGaps);

    expect(gapReport.truncated).toBe(true);
    expect(gapReport.status).toBe('truncated_with_gaps');
    expect(gapReport.workflows[0]!.status).toBe('truncated_with_gaps');
    expect(gapReport.workflows[0]!.runs[0]!.status).toBe('truncated_with_gaps');
    expect(gapReport.workflows[0]!.runs[0]!.interiorGaps).toEqual([
      { startAttempt: 2, endAttempt: 2, missingCount: 1 },
    ]);
  });

  it('bounds work by observed rows even for huge sparse attempt ordinals', async () => {
    const hugeOrdinal = Number.MAX_SAFE_INTEGER;
    const projection = await readPipelineRunHistoryPages({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      readPage: async () =>
        page(
          [
            record({ attempt: 1, conclusion: 'failure' }),
            record({ attempt: hugeOrdinal, conclusion: 'success' }),
          ],
          null,
          true,
        ),
    });

    const report = checkPipelineAttemptGaps(projection);
    const [run] = report.workflows[0]!.runs;

    expect(report.status).toBe('gap_observed');
    expect(run!.observedAttemptCount).toBe(2);
    expect(run!.firstObservedAttempt).toBe(1);
    expect(run!.lastObservedAttempt).toBe(hugeOrdinal);
    expect(run!.leadingGap).toBeNull();
    expect(run!.interiorGaps).toEqual([
      {
        startAttempt: 2,
        endAttempt: hugeOrdinal - 1,
        missingCount: hugeOrdinal - 2,
      },
    ]);
    expect(run!.missingAttemptCount).toBe(hugeOrdinal - 2);
    expect(run!.latestConclusion).toBe('success');
  });

  it('preserves workflow-level incomplete projectionStatus when one workflow has no runs', () => {
    const projection = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW, DEPLOY_WORKFLOW],
      records: [record({ workflowId: CI_WORKFLOW, attempt: 1 })],
    });

    const report = checkPipelineAttemptGaps(projection);

    expect(report.projectionStatus).toBe('incomplete');
    expect(report.truncated).toBe(false);
    expect(report.status).toBe('contiguous');
    expect(report.workflows.map((w) => [w.workflowId, w.projectionStatus, w.status])).toEqual([
      [CI_WORKFLOW, 'completed', 'contiguous'],
      [DEPLOY_WORKFLOW, 'missing', 'no_runs'],
    ]);
  });

  it('fails closed on malformed, duplicate, mismatched, or oversized projections', () => {
    const base = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [record({ attempt: 1 })],
    });

    expect(() =>
      checkPipelineAttemptGaps(null as unknown as PipelineRunHistoryProjection),
    ).toThrowError(new PipelineRunHistoryError('invalid_input'));

    expect(() =>
      checkPipelineAttemptGaps({
        ...base,
        scope: { repositoryId: 0, headSha: SCOPE.headSha },
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_scope'));

    expect(() =>
      checkPipelineAttemptGaps({
        ...base,
        workflows: [...base.workflows, ...base.workflows],
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_input'));

    expect(() =>
      checkPipelineAttemptGaps({
        ...base,
        workflows: [
          {
            ...base.workflows[0]!,
            runs: [
              {
                ...base.workflows[0]!.runs[0]!,
                workflowId: DEPLOY_WORKFLOW,
              },
            ],
          },
        ],
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_input'));

    expect(() =>
      checkPipelineAttemptGaps({
        ...base,
        workflows: [
          {
            ...base.workflows[0]!,
            runs: [
              {
                ...base.workflows[0]!.runs[0]!,
                attempts: [
                  { attempt: 1, status: 'completed', conclusion: 'success' },
                  { attempt: 1, status: 'completed', conclusion: 'success' },
                ],
              },
            ],
          },
        ],
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_input'));

    expect(() =>
      checkPipelineAttemptGaps({
        ...base,
        workflows: Array.from({ length: PIPELINE_RUN_HISTORY_MAX_WORKFLOWS + 1 }, (_, index) => ({
          workflowId: `.github/workflows/w${index}.yml`,
          status: 'missing',
          runs: [],
        })),
      }),
    ).toThrowError(new PipelineRunHistoryError('size_limit'));

    const tooManyAttempts = Array.from(
      { length: PIPELINE_RUN_HISTORY_MAX_RECORDS + 1 },
      (_, index) => ({
        attempt: index + 1,
        status: 'completed' as const,
        conclusion: 'success' as const,
      }),
    );
    expect(() =>
      checkPipelineAttemptGaps({
        ...base,
        workflows: [
          {
            ...base.workflows[0]!,
            runs: [
              {
                ...base.workflows[0]!.runs[0]!,
                latestAttempt: tooManyAttempts[tooManyAttempts.length - 1]!,
                attempts: tooManyAttempts,
              },
            ],
          },
        ],
      }),
    ).toThrowError(new PipelineRunHistoryError('size_limit'));
  });
});
