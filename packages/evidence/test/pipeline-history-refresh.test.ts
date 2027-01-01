import { describe, expect, it } from 'vitest';
import {
  PipelineRunHistoryError,
  type PipelineRunHistoryRecord,
} from '../src/pipeline-run-history.js';
import type { PipelineRunHistoryPage } from '../src/pipeline-history-pages.js';
import {
  readRefreshedPipelineRunHistory,
  type PipelineHistoryRefreshRequest,
  type PipelineRunTarget,
} from '../src/pipeline-history-refresh.js';

const HEAD_A = 'a'.repeat(40);
const HEAD_B = 'b'.repeat(40);
const TARGET: PipelineRunTarget = { repositoryId: 42, pullNumber: 7, headSha: HEAD_A };
const WORKFLOW_CI = '.github/workflows/ci.yml';
const WORKFLOW_DEPLOY = '.github/workflows/deploy.yml';

function record(overrides: Partial<PipelineRunHistoryRecord> = {}): PipelineRunHistoryRecord {
  return {
    repositoryId: TARGET.repositoryId,
    headSha: TARGET.headSha,
    workflowId: WORKFLOW_CI,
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
  scope = { repositoryId: TARGET.repositoryId, headSha: TARGET.headSha },
): PipelineRunHistoryPage {
  return { scope, records, nextCursor, complete };
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('readRefreshedPipelineRunHistory', () => {
  it('snapshots target, workflow roster, and callbacks before awaiting anything', async () => {
    const initialGate = deferred<PipelineRunTarget>();
    const mutableTarget: { repositoryId: number; pullNumber: number; headSha: string } = {
      ...TARGET,
    };
    const mutableWorkflows = [WORKFLOW_CI];
    const requestedCursors: Array<string | null> = [];

    const request: {
      target: PipelineRunTarget;
      workflowIds: string[];
      readCurrentTarget: () => Promise<PipelineRunTarget>;
      readPage: (cursor: string | null) => Promise<PipelineRunHistoryPage>;
    } = {
      target: mutableTarget,
      workflowIds: mutableWorkflows,
      readCurrentTarget: (() => {
        let calls = 0;
        return async () => {
          calls += 1;
          return calls === 1 ? initialGate.promise : { ...TARGET };
        };
      })(),
      readPage: async (cursor) => {
        requestedCursors.push(cursor);
        return page([record()], null, true);
      },
    };

    const run = readRefreshedPipelineRunHistory(request);

    // Mutate every caller-owned field while the initial observation is in flight.
    mutableTarget.repositoryId = 999;
    mutableTarget.pullNumber = 999;
    mutableTarget.headSha = HEAD_B;
    mutableWorkflows.push(WORKFLOW_DEPLOY);
    request.readCurrentTarget = async () => ({
      repositoryId: 999,
      pullNumber: 999,
      headSha: HEAD_B,
    });
    request.readPage = async () => {
      throw new Error('replacement reader must not be called');
    };

    initialGate.resolve({ ...TARGET });
    const result = await run;

    expect(result.outcome).toBe('stable');
    if (result.outcome !== 'stable') {
      return;
    }
    expect(requestedCursors).toEqual([null]);
    expect(result.target).toEqual(TARGET);
    expect(result.projection.scope).toEqual({
      repositoryId: TARGET.repositoryId,
      headSha: TARGET.headSha,
    });
    expect(result.projection.status).toBe('completed');
    expect(result.projection.workflows.map(({ workflowId }) => workflowId)).toEqual([WORKFLOW_CI]);
  });

  it('skips page collection on an initial mismatch across repository, PR, or head', async () => {
    const mismatches: PipelineRunTarget[] = [
      { ...TARGET, headSha: HEAD_B },
      { ...TARGET, repositoryId: 99 },
      { ...TARGET, pullNumber: 8 },
    ];

    for (const observed of mismatches) {
      let pageCalls = 0;
      const result = await readRefreshedPipelineRunHistory({
        target: TARGET,
        workflowIds: [WORKFLOW_CI],
        readCurrentTarget: async () => observed,
        readPage: async () => {
          pageCalls += 1;
          return page([record()], null, true);
        },
      });

      expect(pageCalls).toBe(0);
      expect(result).toEqual({
        outcome: 'withheld',
        reason: 'initial_mismatch',
        target: TARGET,
        observedTarget: observed,
        projection: null,
      });
    }
  });

  it('skips page collection when the initial observation throws or is malformed', async () => {
    let pageCalls = 0;
    const thrown = await readRefreshedPipelineRunHistory({
      target: TARGET,
      workflowIds: [WORKFLOW_CI],
      readCurrentTarget: async () => {
        throw new Error('offline target read failure');
      },
      readPage: async () => {
        pageCalls += 1;
        return page([record()], null, true);
      },
    });
    expect(pageCalls).toBe(0);
    expect(thrown).toEqual({
      outcome: 'withheld',
      reason: 'initial_read_failed',
      target: TARGET,
      observedTarget: null,
      projection: null,
    });

    const malformed = await readRefreshedPipelineRunHistory({
      target: TARGET,
      workflowIds: [WORKFLOW_CI],
      readCurrentTarget: async () => ({ ...TARGET, headSha: 'not-a-sha' }),
      readPage: async () => {
        pageCalls += 1;
        return page([record()], null, true);
      },
    });
    expect(pageCalls).toBe(0);
    expect(malformed.outcome).toBe('withheld');
    expect(malformed.projection).toBeNull();
    if (malformed.outcome === 'withheld') {
      expect(malformed.reason).toBe('initial_read_failed');
    }
  });

  it('withholds all attempt details when the PR advances before a deferred second page finishes', async () => {
    const secondPage = deferred<PipelineRunHistoryPage>();
    let current: PipelineRunTarget = TARGET;

    const run = readRefreshedPipelineRunHistory({
      target: TARGET,
      workflowIds: [WORKFLOW_CI],
      readCurrentTarget: async () => current,
      readPage: async (cursor) =>
        cursor === null
          ? page([record({ attempt: 1, conclusion: 'failure' })], 'page-2', false)
          : secondPage.promise,
    });

    // Advance the PR while the second page is pending.
    current = { ...TARGET, headSha: HEAD_B };
    secondPage.resolve(page([record({ attempt: 2, conclusion: 'success' })], null, true));

    const result = await run;
    expect(result).toEqual({
      outcome: 'withheld',
      reason: 'final_mismatch',
      target: TARGET,
      observedTarget: { ...TARGET, headSha: HEAD_B },
      projection: null,
    });
  });

  it('withholds all attempt details when repository changes with an identical head SHA', async () => {
    let calls = 0;
    const changedRepo: PipelineRunTarget = { ...TARGET, repositoryId: 777 };

    const result = await readRefreshedPipelineRunHistory({
      target: TARGET,
      workflowIds: [WORKFLOW_CI],
      readCurrentTarget: async () => {
        calls += 1;
        return calls === 1 ? TARGET : changedRepo;
      },
      readPage: async () => page([record()], null, true),
    });

    expect(calls).toBe(2);
    expect(result).toEqual({
      outcome: 'withheld',
      reason: 'final_mismatch',
      target: TARGET,
      observedTarget: changedRepo,
      projection: null,
    });
  });

  it('withholds all attempt details when the PR number changes with identical repository and head SHA', async () => {
    let calls = 0;
    const changedPull: PipelineRunTarget = { ...TARGET, pullNumber: 99 };

    const result = await readRefreshedPipelineRunHistory({
      target: TARGET,
      workflowIds: [WORKFLOW_CI],
      readCurrentTarget: async () => {
        calls += 1;
        return calls === 1 ? TARGET : changedPull;
      },
      readPage: async () => page([record()], null, true),
    });

    expect(calls).toBe(2);
    expect(result).toEqual({
      outcome: 'withheld',
      reason: 'final_mismatch',
      target: TARGET,
      observedTarget: changedPull,
      projection: null,
    });
  });

  it('withholds all attempt details when the final observation throws or is malformed', async () => {
    let calls = 0;
    const thrown = await readRefreshedPipelineRunHistory({
      target: TARGET,
      workflowIds: [WORKFLOW_CI],
      readCurrentTarget: async () => {
        calls += 1;
        if (calls === 2) {
          throw new Error('final observation failed');
        }
        return TARGET;
      },
      readPage: async () => page([record()], null, true),
    });

    expect(calls).toBe(2);
    expect(thrown).toEqual({
      outcome: 'withheld',
      reason: 'final_read_failed',
      target: TARGET,
      observedTarget: null,
      projection: null,
    });

    calls = 0;
    const malformed = await readRefreshedPipelineRunHistory({
      target: TARGET,
      workflowIds: [WORKFLOW_CI],
      readCurrentTarget: async () => {
        calls += 1;
        return calls === 1 ? TARGET : ({ ...TARGET, pullNumber: 0 } as PipelineRunTarget);
      },
      readPage: async () => page([record()], null, true),
    });
    expect(malformed).toEqual({
      outcome: 'withheld',
      reason: 'final_read_failed',
      target: TARGET,
      observedTarget: null,
      projection: null,
    });
  });

  it('preserves missing, pending, and truncated outcomes on stable heads', async () => {
    const missing = await readRefreshedPipelineRunHistory({
      target: TARGET,
      workflowIds: [WORKFLOW_CI],
      readCurrentTarget: async () => TARGET,
      readPage: async () => page([], null, true),
    });
    expect(missing.outcome).toBe('stable');
    if (missing.outcome === 'stable') {
      expect(missing.projection.status).toBe('missing');
      expect(missing.projection.truncated).toBe(false);
    }

    const pending = await readRefreshedPipelineRunHistory({
      target: TARGET,
      workflowIds: [WORKFLOW_CI],
      readCurrentTarget: async () => TARGET,
      readPage: async () => page([record({ status: 'in_progress', conclusion: null })], null, true),
    });
    expect(pending.outcome).toBe('stable');
    if (pending.outcome === 'stable') {
      expect(pending.projection.status).toBe('pending');
      expect(pending.projection.truncated).toBe(false);
    }

    const truncated = await readRefreshedPipelineRunHistory({
      target: TARGET,
      workflowIds: [WORKFLOW_CI],
      readCurrentTarget: async () => TARGET,
      readPage: async (cursor) => {
        if (cursor === null) {
          return page([record()], 'page-2', false);
        }
        throw new Error('offline page read failed');
      },
    });
    expect(truncated.outcome).toBe('stable');
    if (truncated.outcome === 'stable') {
      expect(truncated.projection.status).toBe('incomplete');
      expect(truncated.projection.truncated).toBe(true);
    }
  });

  it('preserves rows when the page reader reuses its buffer on a stable head', async () => {
    const sharedRecord: {
      -readonly [K in keyof PipelineRunHistoryRecord]: PipelineRunHistoryRecord[K];
    } = record({ runId: 2001, attempt: 1, conclusion: 'failure' });
    const buffer: PipelineRunHistoryRecord[] = [sharedRecord];

    const result = await readRefreshedPipelineRunHistory({
      target: TARGET,
      workflowIds: [WORKFLOW_CI],
      readCurrentTarget: async () => TARGET,
      readPage: async (cursor) => {
        if (cursor === null) {
          return page(buffer, 'page-2', false);
        }
        sharedRecord.attempt = 2;
        sharedRecord.conclusion = 'success';
        return page(buffer, null, true);
      },
    });

    expect(result.outcome).toBe('stable');
    if (result.outcome !== 'stable') {
      return;
    }
    expect(result.projection.status).toBe('completed');
    expect(result.projection.workflows[0]!.runs[0]!.attempts).toEqual([
      { attempt: 1, status: 'completed', conclusion: 'failure' },
      { attempt: 2, status: 'completed', conclusion: 'success' },
    ]);
  });

  it('projects a stable multi-workflow retry across pages', async () => {
    const result = await readRefreshedPipelineRunHistory({
      target: TARGET,
      workflowIds: [WORKFLOW_DEPLOY, WORKFLOW_CI],
      readCurrentTarget: async () => TARGET,
      readPage: async (cursor) => {
        if (cursor === null) {
          return page(
            [
              record({ workflowId: WORKFLOW_CI, runId: 1001, attempt: 1, conclusion: 'failure' }),
              record({
                workflowId: WORKFLOW_DEPLOY,
                runId: 2001,
                attempt: 1,
                status: 'completed',
                conclusion: 'success',
              }),
            ],
            'page-2',
            false,
          );
        }
        return page(
          [
            record({ workflowId: WORKFLOW_CI, runId: 1001, attempt: 2, conclusion: 'success' }),
            record({
              workflowId: WORKFLOW_DEPLOY,
              runId: 2001,
              attempt: 2,
              status: 'in_progress',
              conclusion: null,
            }),
          ],
          null,
          true,
        );
      },
    });

    expect(result.outcome).toBe('stable');
    if (result.outcome !== 'stable') {
      return;
    }
    expect(result.projection.status).toBe('pending');
    expect(result.projection.workflows).toEqual([
      {
        workflowId: WORKFLOW_CI,
        status: 'completed',
        runs: [
          {
            workflowId: WORKFLOW_CI,
            runId: 1001,
            state: 'completed',
            conclusion: 'success',
            latestAttempt: { attempt: 2, status: 'completed', conclusion: 'success' },
            attempts: [
              { attempt: 1, status: 'completed', conclusion: 'failure' },
              { attempt: 2, status: 'completed', conclusion: 'success' },
            ],
          },
        ],
      },
      {
        workflowId: WORKFLOW_DEPLOY,
        status: 'pending',
        runs: [
          {
            workflowId: WORKFLOW_DEPLOY,
            runId: 2001,
            state: 'pending',
            conclusion: null,
            latestAttempt: { attempt: 2, status: 'in_progress', conclusion: null },
            attempts: [
              { attempt: 1, status: 'completed', conclusion: 'success' },
              { attempt: 2, status: 'in_progress', conclusion: null },
            ],
          },
        ],
      },
    ]);
  });

  it('rejects invalid requests before calling injected observers or readers', async () => {
    let observerCalls = 0;
    let pageCalls = 0;
    const base: PipelineHistoryRefreshRequest = {
      target: TARGET,
      workflowIds: [WORKFLOW_CI],
      readCurrentTarget: async () => {
        observerCalls += 1;
        return TARGET;
      },
      readPage: async () => {
        pageCalls += 1;
        return page([record()], null, true);
      },
    };

    await expect(
      readRefreshedPipelineRunHistory({ ...base, target: { ...TARGET, pullNumber: 0 } }),
    ).rejects.toThrowError(new PipelineRunHistoryError('invalid_scope'));

    await expect(
      readRefreshedPipelineRunHistory({ ...base, workflowIds: [] }),
    ).rejects.toThrowError(new PipelineRunHistoryError('invalid_input'));

    await expect(
      readRefreshedPipelineRunHistory({ ...base, workflowIds: [WORKFLOW_CI, WORKFLOW_CI] }),
    ).rejects.toThrowError(new PipelineRunHistoryError('invalid_input'));

    expect(observerCalls).toBe(0);
    expect(pageCalls).toBe(0);
  });

  it('propagates page reader scope errors without returning a projection', async () => {
    await expect(
      readRefreshedPipelineRunHistory({
        target: TARGET,
        workflowIds: [WORKFLOW_CI],
        readCurrentTarget: async () => TARGET,
        readPage: async () =>
          page([record()], null, true, { repositoryId: 43, headSha: TARGET.headSha }),
      }),
    ).rejects.toThrowError(new PipelineRunHistoryError('invalid_scope'));
  });
});
