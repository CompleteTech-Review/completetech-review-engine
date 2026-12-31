import { describe, expect, it } from 'vitest';
import {
  PipelineRunHistoryError,
  projectPipelineRunHistory,
  type PipelineRunHistoryProjection,
  type PipelineRunHistoryRecord,
  type PipelineRunScope,
} from '../src/pipeline-run-history.js';

const SCOPE: PipelineRunScope = {
  repositoryId: 42,
  headSha: 'a'.repeat(40),
};

const OTHER_HEAD_SHA = 'b'.repeat(40);
const CI_WORKFLOW = '.github/workflows/ci.yml';
const DEPLOY_WORKFLOW = '.github/workflows/deploy.yml';
const UNRELATED_WORKFLOW = '.github/workflows/nightly.yml';

function makeRecord(overrides: Partial<PipelineRunHistoryRecord> = {}): PipelineRunHistoryRecord {
  return {
    repositoryId: SCOPE.repositoryId,
    headSha: SCOPE.headSha,
    workflowId: CI_WORKFLOW,
    runId: 100,
    attempt: 1,
    status: 'completed',
    conclusion: 'success',
    ...overrides,
  };
}

interface GoldenCase {
  readonly name: string;
  readonly workflowIds: readonly string[];
  readonly records: readonly PipelineRunHistoryRecord[];
  readonly truncated?: boolean;
  readonly expected: PipelineRunHistoryProjection;
}

/**
 * Golden cases covering the distinction between a rerun of one Actions run
 * (same runId, higher attempt) and separate sibling runs sharing the same
 * workflow label (distinct runIds).
 *
 * Notice that `status: 'completed'` only means every required workflow has at
 * least one run and every observed run's latest attempt reached the completed
 * lifecycle state. It never asserts that every run concluded with `success`.
 */
const GOLDEN_CASES: readonly GoldenCase[] = [
  {
    name: 'older pending run alongside a completed sibling keeps workflow and overall pending',
    workflowIds: [CI_WORKFLOW],
    records: [
      makeRecord({
        workflowId: CI_WORKFLOW,
        runId: 100,
        attempt: 1,
        status: 'in_progress',
        conclusion: null,
      }),
      makeRecord({
        workflowId: CI_WORKFLOW,
        runId: 200,
        attempt: 1,
        status: 'completed',
        conclusion: 'success',
      }),
    ],
    expected: {
      status: 'pending',
      scope: SCOPE,
      truncated: false,
      deduplicatedCount: 0,
      ignoredOtherHeadCount: 0,
      ignoredUnrelatedWorkflowCount: 0,
      workflows: [
        {
          workflowId: CI_WORKFLOW,
          status: 'pending',
          runs: [
            {
              workflowId: CI_WORKFLOW,
              runId: 100,
              state: 'pending',
              conclusion: null,
              latestAttempt: { attempt: 1, status: 'in_progress', conclusion: null },
              attempts: [{ attempt: 1, status: 'in_progress', conclusion: null }],
            },
            {
              workflowId: CI_WORKFLOW,
              runId: 200,
              state: 'completed',
              conclusion: 'success',
              latestAttempt: { attempt: 1, status: 'completed', conclusion: 'success' },
              attempts: [{ attempt: 1, status: 'completed', conclusion: 'success' }],
            },
          ],
        },
      ],
    },
  },
  {
    name: 'completing the older run on attempt 2 preserves attempt 1 and completes the workflow with mixed conclusions',
    workflowIds: [CI_WORKFLOW],
    records: [
      makeRecord({
        workflowId: CI_WORKFLOW,
        runId: 100,
        attempt: 1,
        status: 'in_progress',
        conclusion: null,
      }),
      makeRecord({
        workflowId: CI_WORKFLOW,
        runId: 100,
        attempt: 2,
        status: 'completed',
        conclusion: 'failure',
      }),
      makeRecord({
        workflowId: CI_WORKFLOW,
        runId: 200,
        attempt: 1,
        status: 'completed',
        conclusion: 'success',
      }),
    ],
    expected: {
      status: 'completed',
      scope: SCOPE,
      truncated: false,
      deduplicatedCount: 0,
      ignoredOtherHeadCount: 0,
      ignoredUnrelatedWorkflowCount: 0,
      workflows: [
        {
          workflowId: CI_WORKFLOW,
          status: 'completed',
          runs: [
            {
              workflowId: CI_WORKFLOW,
              runId: 100,
              state: 'completed',
              conclusion: 'failure',
              latestAttempt: { attempt: 2, status: 'completed', conclusion: 'failure' },
              attempts: [
                { attempt: 1, status: 'in_progress', conclusion: null },
                { attempt: 2, status: 'completed', conclusion: 'failure' },
              ],
            },
            {
              workflowId: CI_WORKFLOW,
              runId: 200,
              state: 'completed',
              conclusion: 'success',
              latestAttempt: { attempt: 1, status: 'completed', conclusion: 'success' },
              attempts: [{ attempt: 1, status: 'completed', conclusion: 'success' }],
            },
          ],
        },
      ],
    },
  },
  {
    name: 'missing required workflow yields overall incomplete while preserving observed workflow status and sibling runs',
    workflowIds: [CI_WORKFLOW, DEPLOY_WORKFLOW],
    records: [
      makeRecord({
        workflowId: CI_WORKFLOW,
        runId: 100,
        attempt: 1,
        status: 'completed',
        conclusion: 'failure',
      }),
      makeRecord({
        workflowId: CI_WORKFLOW,
        runId: 200,
        attempt: 1,
        status: 'completed',
        conclusion: 'success',
      }),
    ],
    expected: {
      status: 'incomplete',
      scope: SCOPE,
      truncated: false,
      deduplicatedCount: 0,
      ignoredOtherHeadCount: 0,
      ignoredUnrelatedWorkflowCount: 0,
      workflows: [
        {
          workflowId: CI_WORKFLOW,
          status: 'completed',
          runs: [
            {
              workflowId: CI_WORKFLOW,
              runId: 100,
              state: 'completed',
              conclusion: 'failure',
              latestAttempt: { attempt: 1, status: 'completed', conclusion: 'failure' },
              attempts: [{ attempt: 1, status: 'completed', conclusion: 'failure' }],
            },
            {
              workflowId: CI_WORKFLOW,
              runId: 200,
              state: 'completed',
              conclusion: 'success',
              latestAttempt: { attempt: 1, status: 'completed', conclusion: 'success' },
              attempts: [{ attempt: 1, status: 'completed', conclusion: 'success' }],
            },
          ],
        },
        {
          workflowId: DEPLOY_WORKFLOW,
          status: 'missing',
          runs: [],
        },
      ],
    },
  },
  {
    name: 'truncated history overrides completed workflow and overall status to incomplete',
    workflowIds: [CI_WORKFLOW, DEPLOY_WORKFLOW],
    truncated: true,
    records: [
      makeRecord({
        workflowId: CI_WORKFLOW,
        runId: 100,
        attempt: 1,
        status: 'completed',
        conclusion: 'success',
      }),
      makeRecord({
        workflowId: CI_WORKFLOW,
        runId: 100,
        attempt: 2,
        status: 'completed',
        conclusion: 'timed_out',
      }),
      makeRecord({
        workflowId: CI_WORKFLOW,
        runId: 200,
        attempt: 1,
        status: 'completed',
        conclusion: 'success',
      }),
      makeRecord({
        workflowId: DEPLOY_WORKFLOW,
        runId: 300,
        attempt: 1,
        status: 'completed',
        conclusion: 'success',
      }),
    ],
    expected: {
      status: 'incomplete',
      scope: SCOPE,
      truncated: true,
      deduplicatedCount: 0,
      ignoredOtherHeadCount: 0,
      ignoredUnrelatedWorkflowCount: 0,
      workflows: [
        {
          workflowId: CI_WORKFLOW,
          status: 'incomplete',
          runs: [
            {
              workflowId: CI_WORKFLOW,
              runId: 100,
              state: 'completed',
              conclusion: 'timed_out',
              latestAttempt: { attempt: 2, status: 'completed', conclusion: 'timed_out' },
              attempts: [
                { attempt: 1, status: 'completed', conclusion: 'success' },
                { attempt: 2, status: 'completed', conclusion: 'timed_out' },
              ],
            },
            {
              workflowId: CI_WORKFLOW,
              runId: 200,
              state: 'completed',
              conclusion: 'success',
              latestAttempt: { attempt: 1, status: 'completed', conclusion: 'success' },
              attempts: [{ attempt: 1, status: 'completed', conclusion: 'success' }],
            },
          ],
        },
        {
          workflowId: DEPLOY_WORKFLOW,
          status: 'incomplete',
          runs: [
            {
              workflowId: DEPLOY_WORKFLOW,
              runId: 300,
              state: 'completed',
              conclusion: 'success',
              latestAttempt: { attempt: 1, status: 'completed', conclusion: 'success' },
              attempts: [{ attempt: 1, status: 'completed', conclusion: 'success' }],
            },
          ],
        },
      ],
    },
  },
  {
    name: 'unrelated head and unrelated workflow records are excluded without satisfying required workflows or altering selected attempts',
    workflowIds: [CI_WORKFLOW, DEPLOY_WORKFLOW],
    records: [
      makeRecord({
        headSha: OTHER_HEAD_SHA,
        workflowId: DEPLOY_WORKFLOW,
        runId: 900,
        attempt: 1,
        status: 'completed',
        conclusion: 'success',
      }),
      makeRecord({
        headSha: OTHER_HEAD_SHA,
        workflowId: CI_WORKFLOW,
        runId: 100,
        attempt: 3,
        status: 'completed',
        conclusion: 'success',
      }),
      makeRecord({
        workflowId: UNRELATED_WORKFLOW,
        runId: 950,
        attempt: 1,
        status: 'completed',
        conclusion: 'success',
      }),
      makeRecord({
        workflowId: CI_WORKFLOW,
        runId: 100,
        attempt: 1,
        status: 'in_progress',
        conclusion: null,
      }),
      makeRecord({
        workflowId: CI_WORKFLOW,
        runId: 100,
        attempt: 2,
        status: 'completed',
        conclusion: 'cancelled',
      }),
      makeRecord({
        workflowId: CI_WORKFLOW,
        runId: 200,
        attempt: 1,
        status: 'completed',
        conclusion: 'success',
      }),
    ],
    expected: {
      status: 'incomplete',
      scope: SCOPE,
      truncated: false,
      deduplicatedCount: 0,
      ignoredOtherHeadCount: 2,
      ignoredUnrelatedWorkflowCount: 1,
      workflows: [
        {
          workflowId: CI_WORKFLOW,
          status: 'completed',
          runs: [
            {
              workflowId: CI_WORKFLOW,
              runId: 100,
              state: 'completed',
              conclusion: 'cancelled',
              latestAttempt: { attempt: 2, status: 'completed', conclusion: 'cancelled' },
              attempts: [
                { attempt: 1, status: 'in_progress', conclusion: null },
                { attempt: 2, status: 'completed', conclusion: 'cancelled' },
              ],
            },
            {
              workflowId: CI_WORKFLOW,
              runId: 200,
              state: 'completed',
              conclusion: 'success',
              latestAttempt: { attempt: 1, status: 'completed', conclusion: 'success' },
              attempts: [{ attempt: 1, status: 'completed', conclusion: 'success' }],
            },
          ],
        },
        {
          workflowId: DEPLOY_WORKFLOW,
          status: 'missing',
          runs: [],
        },
      ],
    },
  },
];

describe('PipelineGuard mixed run and rerun rollup golden suite', () => {
  for (const golden of GOLDEN_CASES) {
    it(golden.name, () => {
      const result = projectPipelineRunHistory({
        scope: SCOPE,
        workflowIds: golden.workflowIds,
        records: golden.records,
        ...(golden.truncated === undefined ? {} : { truncated: golden.truncated }),
      });

      expect(result).toEqual(golden.expected);
    });
  }

  it('keeps selected attempts, per-run conclusions, workflow status, overall status, and counters identical when input order is reversed', () => {
    for (const golden of GOLDEN_CASES) {
      const reversed = projectPipelineRunHistory({
        scope: SCOPE,
        workflowIds: [...golden.workflowIds].reverse(),
        records: [...golden.records].reverse(),
        ...(golden.truncated === undefined ? {} : { truncated: golden.truncated }),
      });

      expect(reversed).toEqual(golden.expected);
    }
  });

  it('deduplicates exact duplicate replays without changing selected attempts, conclusions, statuses, or exclusion counters', () => {
    const baseRecords: readonly PipelineRunHistoryRecord[] = [
      makeRecord({
        workflowId: CI_WORKFLOW,
        runId: 100,
        attempt: 1,
        status: 'in_progress',
        conclusion: null,
      }),
      makeRecord({
        workflowId: CI_WORKFLOW,
        runId: 100,
        attempt: 2,
        status: 'completed',
        conclusion: 'failure',
      }),
      makeRecord({
        workflowId: CI_WORKFLOW,
        runId: 200,
        attempt: 1,
        status: 'completed',
        conclusion: 'success',
      }),
      makeRecord({
        headSha: OTHER_HEAD_SHA,
        workflowId: CI_WORKFLOW,
        runId: 800,
        attempt: 1,
        status: 'completed',
        conclusion: 'success',
      }),
      makeRecord({
        workflowId: UNRELATED_WORKFLOW,
        runId: 801,
        attempt: 1,
        status: 'completed',
        conclusion: 'success',
      }),
    ];

    const baseline = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: baseRecords,
    });

    const withDuplicates = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        ...baseRecords,
        { ...baseRecords[0]! },
        { ...baseRecords[1]! },
        { ...baseRecords[2]! },
        { ...baseRecords[2]! },
      ],
    });

    expect(withDuplicates.status).toBe(baseline.status);
    expect(withDuplicates.workflows).toEqual(baseline.workflows);
    expect(withDuplicates.ignoredOtherHeadCount).toBe(baseline.ignoredOtherHeadCount);
    expect(withDuplicates.ignoredUnrelatedWorkflowCount).toBe(
      baseline.ignoredUnrelatedWorkflowCount,
    );
    expect(withDuplicates.deduplicatedCount).toBe(4);
  });

  it('does not count duplicate other-head or unrelated-workflow records as deduplicated attempts', () => {
    const otherHeadRecord = makeRecord({
      headSha: OTHER_HEAD_SHA,
      workflowId: CI_WORKFLOW,
      runId: 700,
      attempt: 1,
      status: 'completed',
      conclusion: 'success',
    });
    const unrelatedRecord = makeRecord({
      workflowId: UNRELATED_WORKFLOW,
      runId: 701,
      attempt: 1,
      status: 'completed',
      conclusion: 'success',
    });

    const result = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        makeRecord({
          workflowId: CI_WORKFLOW,
          runId: 100,
          attempt: 1,
          status: 'completed',
          conclusion: 'success',
        }),
        otherHeadRecord,
        { ...otherHeadRecord },
        unrelatedRecord,
        { ...unrelatedRecord },
      ],
    });

    expect(result.status).toBe('completed');
    expect(result.deduplicatedCount).toBe(0);
    expect(result.ignoredOtherHeadCount).toBe(2);
    expect(result.ignoredUnrelatedWorkflowCount).toBe(2);
  });

  it('rejects a run ID attributed to conflicting expected workflows', () => {
    expect(() =>
      projectPipelineRunHistory({
        scope: SCOPE,
        workflowIds: [CI_WORKFLOW, DEPLOY_WORKFLOW],
        records: [
          makeRecord({
            workflowId: CI_WORKFLOW,
            runId: 500,
            attempt: 1,
            status: 'in_progress',
            conclusion: null,
          }),
          makeRecord({
            workflowId: DEPLOY_WORKFLOW,
            runId: 500,
            attempt: 2,
            status: 'completed',
            conclusion: 'success',
          }),
        ],
      }),
    ).toThrowError(new PipelineRunHistoryError('conflicting_duplicate'));
  });

  it('tracks completed history separately from success when an earlier or sibling run did not succeed', () => {
    const result = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        makeRecord({
          workflowId: CI_WORKFLOW,
          runId: 100,
          attempt: 1,
          status: 'completed',
          conclusion: 'success',
        }),
        makeRecord({
          workflowId: CI_WORKFLOW,
          runId: 100,
          attempt: 2,
          status: 'completed',
          conclusion: 'failure',
        }),
        makeRecord({
          workflowId: CI_WORKFLOW,
          runId: 200,
          attempt: 1,
          status: 'completed',
          conclusion: 'success',
        }),
      ],
    });

    expect(result.status).toBe('completed');
    expect(result.workflows[0]!.status).toBe('completed');
    expect(result.workflows[0]!.runs.map((run) => [run.runId, run.state, run.conclusion])).toEqual([
      [100, 'completed', 'failure'],
      [200, 'completed', 'success'],
    ]);
  });
});
