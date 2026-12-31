import { describe, expect, it } from 'vitest';
import {
  PIPELINE_PENDING_STREAKS_MAX_HEADS,
  summarizePipelinePendingStreaks,
} from '../src/pipeline-pending-streaks.js';
import {
  PipelineRunHistoryError,
  type PipelineRunHistoryRecord,
  type PipelineRunHistoryRequest,
  type PipelineRunScope,
} from '../src/pipeline-run-history.js';

const REPO_ID = 42;
const OTHER_REPO_ID = 99;

const HEAD_1 = 'd'.repeat(40);
const HEAD_2 = 'b'.repeat(40);
const HEAD_3 = 'c'.repeat(40);
const HEAD_4 = 'a'.repeat(40);
const HEAD_5 = 'e'.repeat(40);
const STALE_HEAD = 'f'.repeat(40);

const CI = '.github/workflows/ci.yml';
const SECURITY = '.github/workflows/security.yml';
const DEPLOY = '.github/workflows/deploy.yml';

function makeScope(headSha: string, repositoryId = REPO_ID): PipelineRunScope {
  return { repositoryId, headSha };
}

function makeRecord(
  headSha: string,
  overrides: Partial<PipelineRunHistoryRecord> = {},
): PipelineRunHistoryRecord {
  return {
    repositoryId: REPO_ID,
    headSha,
    workflowId: CI,
    runId: 100,
    attempt: 1,
    status: 'completed',
    conclusion: 'success',
    ...overrides,
  };
}

function makeRequest(
  headSha: string,
  workflowIds: readonly string[],
  records: readonly PipelineRunHistoryRecord[],
  options: { repositoryId?: number; truncated?: boolean } = {},
): PipelineRunHistoryRequest {
  return {
    scope: makeScope(headSha, options.repositoryId ?? REPO_ID),
    workflowIds,
    records,
    ...(options.truncated !== undefined ? { truncated: options.truncated } : {}),
  };
}

function expectErrorReason(fn: () => unknown, reason: PipelineRunHistoryError['reason']): void {
  try {
    fn();
    expect.unreachable(`Expected PipelineRunHistoryError(${reason})`);
  } catch (error) {
    expect(error).toBeInstanceOf(PipelineRunHistoryError);
    expect((error as PipelineRunHistoryError).reason).toBe(reason);
  }
}

describe('summarizePipelinePendingStreaks', () => {
  it('summarizes overlapping stretches across workflows and preserves caller head order', () => {
    const summary = summarizePipelinePendingStreaks([
      makeRequest(
        HEAD_1,
        [SECURITY, CI],
        [
          makeRecord(HEAD_1, {
            workflowId: CI,
            runId: 10,
            status: 'in_progress',
            conclusion: null,
          }),
          makeRecord(HEAD_1, {
            workflowId: SECURITY,
            runId: 20,
            status: 'completed',
            conclusion: 'success',
          }),
        ],
      ),
      makeRequest(
        HEAD_2,
        [CI, SECURITY],
        [
          makeRecord(HEAD_2, { workflowId: CI, runId: 12, status: 'queued', conclusion: null }),
          makeRecord(HEAD_2, { workflowId: CI, runId: 11, status: 'waiting', conclusion: null }),
          makeRecord(HEAD_2, {
            workflowId: SECURITY,
            runId: 21,
            status: 'pending',
            conclusion: null,
          }),
        ],
      ),
      makeRequest(
        HEAD_3,
        [CI, SECURITY],
        [
          makeRecord(HEAD_3, { workflowId: CI, runId: 13, status: 'requested', conclusion: null }),
          makeRecord(HEAD_3, {
            workflowId: SECURITY,
            runId: 22,
            status: 'in_progress',
            conclusion: null,
          }),
        ],
      ),
      makeRequest(
        HEAD_4,
        [CI, SECURITY],
        [
          makeRecord(HEAD_4, {
            workflowId: CI,
            runId: 14,
            status: 'completed',
            conclusion: 'success',
          }),
          makeRecord(HEAD_4, {
            workflowId: SECURITY,
            runId: 23,
            status: 'queued',
            conclusion: null,
          }),
        ],
      ),
    ]);

    expect(summary.repositoryId).toBe(REPO_ID);
    expect(summary.workflowIds).toEqual([CI, SECURITY]);
    expect(summary.headShas).toEqual([HEAD_1, HEAD_2, HEAD_3, HEAD_4]);
    expect(summary.uncertain).toBe(false);
    expect(summary.uncertainHeadShas).toEqual([]);
    expect(summary.streaks).toEqual([
      {
        workflowId: CI,
        startHeadIndex: 0,
        endHeadIndex: 2,
        startHeadSha: HEAD_1,
        endHeadSha: HEAD_3,
        headCount: 3,
        witnesses: [
          { headIndex: 0, headSha: HEAD_1, pendingRunIds: [10] },
          { headIndex: 1, headSha: HEAD_2, pendingRunIds: [11, 12] },
          { headIndex: 2, headSha: HEAD_3, pendingRunIds: [13] },
        ],
      },
      {
        workflowId: SECURITY,
        startHeadIndex: 1,
        endHeadIndex: 3,
        startHeadSha: HEAD_2,
        endHeadSha: HEAD_4,
        headCount: 3,
        witnesses: [
          { headIndex: 1, headSha: HEAD_2, pendingRunIds: [21] },
          { headIndex: 2, headSha: HEAD_3, pendingRunIds: [22] },
          { headIndex: 3, headSha: HEAD_4, pendingRunIds: [23] },
        ],
      },
    ]);

    expect(Object.isFrozen(summary)).toBe(true);
    expect(Object.isFrozen(summary.headShas)).toBe(true);
    expect(Object.isFrozen(summary.streaks)).toBe(true);
    expect(Object.isFrozen(summary.streaks[0]!)).toBe(true);
    expect(Object.isFrozen(summary.streaks[0]!.witnesses)).toBe(true);
    expect(Object.isFrozen(summary.streaks[0]!.witnesses[0]!.pendingRunIds)).toBe(true);
  });

  it('ignores single-head pending states and breaks stretches on completed or missing workflows', () => {
    const summary = summarizePipelinePendingStreaks([
      makeRequest(
        HEAD_1,
        [CI, SECURITY],
        [
          makeRecord(HEAD_1, { workflowId: CI, runId: 1, status: 'pending', conclusion: null }),
          makeRecord(HEAD_1, {
            workflowId: SECURITY,
            runId: 10,
            status: 'pending',
            conclusion: null,
          }),
        ],
      ),
      makeRequest(
        HEAD_2,
        [CI, SECURITY],
        [
          makeRecord(HEAD_2, {
            workflowId: CI,
            runId: 2,
            status: 'completed',
            conclusion: 'success',
          }),
          // SECURITY missing at HEAD_2
        ],
      ),
      makeRequest(
        HEAD_3,
        [CI, SECURITY],
        [
          makeRecord(HEAD_3, { workflowId: CI, runId: 3, status: 'pending', conclusion: null }),
          makeRecord(HEAD_3, {
            workflowId: SECURITY,
            runId: 12,
            status: 'pending',
            conclusion: null,
          }),
        ],
      ),
      makeRequest(
        HEAD_4,
        [CI, SECURITY],
        [
          makeRecord(HEAD_4, { workflowId: CI, runId: 4, status: 'pending', conclusion: null }),
          makeRecord(HEAD_4, {
            workflowId: SECURITY,
            runId: 13,
            status: 'pending',
            conclusion: null,
          }),
        ],
      ),
      makeRequest(
        HEAD_5,
        [CI, SECURITY],
        [
          makeRecord(HEAD_5, {
            workflowId: CI,
            runId: 5,
            status: 'completed',
            conclusion: 'failure',
          }),
          makeRecord(HEAD_5, {
            workflowId: SECURITY,
            runId: 14,
            status: 'pending',
            conclusion: null,
          }),
        ],
      ),
    ]);

    const ci = summary.workflows.find((w) => w.workflowId === CI)!;
    const security = summary.workflows.find((w) => w.workflowId === SECURITY)!;

    expect(ci.observations.map((o) => o.state)).toEqual([
      'pending',
      'completed',
      'pending',
      'pending',
      'completed',
    ]);
    expect(ci.streaks).toEqual([
      {
        workflowId: CI,
        startHeadIndex: 2,
        endHeadIndex: 3,
        startHeadSha: HEAD_3,
        endHeadSha: HEAD_4,
        headCount: 2,
        witnesses: [
          { headIndex: 2, headSha: HEAD_3, pendingRunIds: [3] },
          { headIndex: 3, headSha: HEAD_4, pendingRunIds: [4] },
        ],
      },
    ]);

    expect(security.observations.map((o) => o.state)).toEqual([
      'pending',
      'missing',
      'pending',
      'pending',
      'pending',
    ]);
    expect(security.streaks).toEqual([
      {
        workflowId: SECURITY,
        startHeadIndex: 2,
        endHeadIndex: 4,
        startHeadSha: HEAD_3,
        endHeadSha: HEAD_5,
        headCount: 3,
        witnesses: [
          { headIndex: 2, headSha: HEAD_3, pendingRunIds: [12] },
          { headIndex: 3, headSha: HEAD_4, pendingRunIds: [13] },
          { headIndex: 4, headSha: HEAD_5, pendingRunIds: [14] },
        ],
      },
    ]);
  });

  it('breaks continuity on truncated observations and marks them explicitly uncertain', () => {
    const summary = summarizePipelinePendingStreaks([
      makeRequest(
        HEAD_1,
        [CI],
        [makeRecord(HEAD_1, { runId: 1, status: 'queued', conclusion: null })],
      ),
      makeRequest(
        HEAD_2,
        [CI],
        [makeRecord(HEAD_2, { runId: 2, status: 'queued', conclusion: null })],
      ),
      makeRequest(
        HEAD_3,
        [CI],
        [makeRecord(HEAD_3, { runId: 3, status: 'in_progress', conclusion: null })],
        { truncated: true },
      ),
      makeRequest(
        HEAD_4,
        [CI],
        [makeRecord(HEAD_4, { runId: 4, status: 'queued', conclusion: null })],
      ),
      makeRequest(
        HEAD_5,
        [CI],
        [makeRecord(HEAD_5, { runId: 5, status: 'queued', conclusion: null })],
      ),
    ]);

    expect(summary.uncertain).toBe(true);
    expect(summary.uncertainHeadShas).toEqual([HEAD_3]);
    expect(summary.workflows[0]!.uncertain).toBe(true);
    expect(summary.workflows[0]!.observations[2]).toEqual({
      headIndex: 2,
      headSha: HEAD_3,
      state: 'uncertain',
      projectionStatus: 'incomplete',
      truncated: true,
      pendingRunIds: [3],
    });
    expect(summary.streaks).toHaveLength(2);
    expect(summary.streaks[0]!.startHeadSha).toBe(HEAD_1);
    expect(summary.streaks[0]!.endHeadSha).toBe(HEAD_2);
    expect(summary.streaks[1]!.startHeadSha).toBe(HEAD_4);
    expect(summary.streaks[1]!.endHeadSha).toBe(HEAD_5);
  });

  it('treats reruns that finish within a head as completed and reruns that become pending as pending', () => {
    const summary = summarizePipelinePendingStreaks([
      makeRequest(
        HEAD_1,
        [CI],
        [
          makeRecord(HEAD_1, { runId: 10, attempt: 1, status: 'completed', conclusion: 'failure' }),
          makeRecord(HEAD_1, { runId: 10, attempt: 2, status: 'in_progress', conclusion: null }),
        ],
      ),
      makeRequest(
        HEAD_2,
        [CI],
        [
          makeRecord(HEAD_2, { runId: 20, attempt: 2, status: 'completed', conclusion: 'success' }),
          makeRecord(HEAD_2, { runId: 20, attempt: 1, status: 'queued', conclusion: null }),
        ],
      ),
      makeRequest(
        HEAD_3,
        [CI],
        [makeRecord(HEAD_3, { runId: 30, attempt: 1, status: 'queued', conclusion: null })],
      ),
    ]);

    expect(summary.workflows[0]!.observations.map((o) => o.state)).toEqual([
      'pending',
      'completed',
      'pending',
    ]);
    expect(summary.streaks).toEqual([]);
  });

  it('ignores other-head records, deduplicates replays, and produces identical output for permuted rows', () => {
    const rowsHead1 = [
      makeRecord(HEAD_1, { workflowId: CI, runId: 200, status: 'in_progress', conclusion: null }),
      makeRecord(HEAD_1, { workflowId: CI, runId: 100, status: 'queued', conclusion: null }),
      makeRecord(STALE_HEAD, {
        workflowId: CI,
        runId: 999,
        status: 'completed',
        conclusion: 'success',
      }),
      makeRecord(HEAD_1, { workflowId: DEPLOY, runId: 500, status: 'pending', conclusion: null }),
      makeRecord(HEAD_1, { workflowId: CI, runId: 100, status: 'queued', conclusion: null }),
    ];
    const rowsHead2 = [
      makeRecord(HEAD_2, { workflowId: CI, runId: 300, status: 'waiting', conclusion: null }),
      makeRecord(HEAD_2, { workflowId: CI, runId: 250, status: 'pending', conclusion: null }),
      makeRecord(STALE_HEAD, { workflowId: CI, runId: 888, status: 'pending', conclusion: null }),
    ];

    const forward = summarizePipelinePendingStreaks([
      makeRequest(HEAD_1, [CI], rowsHead1),
      makeRequest(HEAD_2, [CI], rowsHead2),
    ]);
    const reversed = summarizePipelinePendingStreaks([
      makeRequest(HEAD_1, [CI], [...rowsHead1].reverse()),
      makeRequest(HEAD_2, [CI], [...rowsHead2].reverse()),
    ]);

    expect(reversed).toEqual(forward);
    expect(forward.totalIgnoredOtherHeadCount).toBe(2);
    expect(forward.totalIgnoredUnrelatedWorkflowCount).toBe(1);
    expect(forward.totalDeduplicatedCount).toBe(1);
    expect(forward.streaks).toEqual([
      {
        workflowId: CI,
        startHeadIndex: 0,
        endHeadIndex: 1,
        startHeadSha: HEAD_1,
        endHeadSha: HEAD_2,
        headCount: 2,
        witnesses: [
          { headIndex: 0, headSha: HEAD_1, pendingRunIds: [100, 200] },
          { headIndex: 1, headSha: HEAD_2, pendingRunIds: [250, 300] },
        ],
      },
    ]);
  });

  it('rejects empty input, repeated heads, mixed scopes, mismatched workflow inventories, and excess heads', () => {
    expectErrorReason(() => summarizePipelinePendingStreaks([]), 'invalid_input');
    expectErrorReason(
      () => summarizePipelinePendingStreaks(null as unknown as PipelineRunHistoryRequest[]),
      'invalid_input',
    );
    expectErrorReason(
      () =>
        summarizePipelinePendingStreaks([
          makeRequest(HEAD_1, [CI], []),
          makeRequest(HEAD_1, [CI], []),
        ]),
      'invalid_scope',
    );
    expectErrorReason(
      () =>
        summarizePipelinePendingStreaks([
          makeRequest(HEAD_1, [CI], [], { repositoryId: REPO_ID }),
          makeRequest(HEAD_2, [CI], [], { repositoryId: OTHER_REPO_ID }),
        ]),
      'invalid_scope',
    );
    expectErrorReason(
      () =>
        summarizePipelinePendingStreaks([
          makeRequest(HEAD_1, [CI, SECURITY], []),
          makeRequest(HEAD_2, [CI], []),
        ]),
      'invalid_input',
    );
    expectErrorReason(
      () =>
        summarizePipelinePendingStreaks([
          makeRequest(HEAD_1, [CI], [makeRecord(HEAD_1, { repositoryId: OTHER_REPO_ID })]),
        ]),
      'invalid_scope',
    );

    const tooManyHeads = Array.from({ length: PIPELINE_PENDING_STREAKS_MAX_HEADS + 1 }, (_, i) =>
      makeRequest(i.toString(16).padStart(40, '0'), [CI], []),
    );
    expectErrorReason(() => summarizePipelinePendingStreaks(tooManyHeads), 'size_limit');
  });
});
