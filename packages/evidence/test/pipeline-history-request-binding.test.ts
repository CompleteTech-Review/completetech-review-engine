import { describe, expect, it } from 'vitest';
import {
  PipelineRunHistoryError,
  type PipelineRunHistoryRecord,
  type PipelineRunScope,
} from '../src/pipeline-run-history.js';
import {
  PIPELINE_RUN_HISTORY_MAX_PAGES,
  readPipelineRunHistoryPages,
  type PipelineRunHistoryPage,
  type PipelineRunHistoryPagesRequest,
} from '../src/pipeline-history-pages.js';

const ORIGINAL_SCOPE: PipelineRunScope = { repositoryId: 42, headSha: 'a'.repeat(40) };
const REPLACEMENT_SCOPE: PipelineRunScope = { repositoryId: 99, headSha: 'b'.repeat(40) };
const ORIGINAL_WORKFLOW = '.github/workflows/ci.yml';
const REPLACEMENT_WORKFLOW = '.github/workflows/other.yml';

function record(overrides: Partial<PipelineRunHistoryRecord> = {}): PipelineRunHistoryRecord {
  return {
    ...ORIGINAL_SCOPE,
    workflowId: ORIGINAL_WORKFLOW,
    runId: 1001,
    attempt: 1,
    status: 'completed',
    conclusion: 'success',
    ...overrides,
  };
}

function page(
  scope: PipelineRunScope,
  records: readonly PipelineRunHistoryRecord[],
  nextCursor: string | null,
  complete: boolean,
): PipelineRunHistoryPage {
  return { scope, records, nextCursor, complete };
}

describe('readPipelineRunHistoryPages request binding', () => {
  it('keeps the entry repository, head and workflow selection when the request is mutated during the first call', async () => {
    const workflowIds = [ORIGINAL_WORKFLOW];
    const request: {
      scope: { repositoryId: number; headSha: string };
      workflowIds: string[];
      readPage: (cursor: string | null) => Promise<PipelineRunHistoryPage>;
    } = {
      scope: { ...ORIGINAL_SCOPE },
      workflowIds,
      readPage: async (cursor) => {
        if (cursor === null) {
          request.scope.repositoryId = REPLACEMENT_SCOPE.repositoryId;
          request.scope.headSha = REPLACEMENT_SCOPE.headSha;
          request.scope = { ...REPLACEMENT_SCOPE };
          workflowIds[0] = REPLACEMENT_WORKFLOW;
          request.workflowIds = [REPLACEMENT_WORKFLOW];
          return page(ORIGINAL_SCOPE, [record({ attempt: 1 })], 'page-2', false);
        }
        return page(ORIGINAL_SCOPE, [record({ attempt: 2, conclusion: 'failure' })], null, true);
      },
    };

    const result = await readPipelineRunHistoryPages(request);

    expect(result.scope).toEqual(ORIGINAL_SCOPE);
    expect(result.status).toBe('completed');
    expect(result.workflows.map(({ workflowId }) => workflowId)).toEqual([ORIGINAL_WORKFLOW]);
    expect(result.workflows[0]!.runs[0]!.attempts.map(({ attempt }) => attempt)).toEqual([1, 2]);
  });

  it('keeps the entry workflow selection when the caller replaces the workflow array between pages', async () => {
    const request: {
      scope: PipelineRunScope;
      workflowIds: string[];
      readPage: (cursor: string | null) => Promise<PipelineRunHistoryPage>;
    } = {
      scope: ORIGINAL_SCOPE,
      workflowIds: [ORIGINAL_WORKFLOW],
      readPage: async (cursor) => {
        if (cursor === null) {
          return page(ORIGINAL_SCOPE, [record({ runId: 1001 })], 'page-2', false);
        }
        request.workflowIds = [REPLACEMENT_WORKFLOW];
        return page(
          ORIGINAL_SCOPE,
          [record({ runId: 1002, workflowId: REPLACEMENT_WORKFLOW })],
          null,
          true,
        );
      },
    };

    const result = await readPipelineRunHistoryPages(request);

    expect(result.scope).toEqual(ORIGINAL_SCOPE);
    expect(result.workflows.map(({ workflowId }) => workflowId)).toEqual([ORIGINAL_WORKFLOW]);
    expect(result.workflows[0]!.runs.map(({ runId }) => runId)).toEqual([1001]);
    expect(result.ignoredUnrelatedWorkflowCount).toBe(1);
  });

  it('rejects a second page for a replacement head with invalid_scope', async () => {
    let calls = 0;
    const request: {
      scope: PipelineRunScope;
      workflowIds: string[];
      readPage: (cursor: string | null) => Promise<PipelineRunHistoryPage>;
    } = {
      scope: { ...ORIGINAL_SCOPE },
      workflowIds: [ORIGINAL_WORKFLOW],
      readPage: async (cursor) => {
        calls += 1;
        if (cursor === null) {
          request.scope = { repositoryId: ORIGINAL_SCOPE.repositoryId, headSha: 'b'.repeat(40) };
          return page(ORIGINAL_SCOPE, [record({ runId: 1001 })], 'page-2', false);
        }
        return page(
          { repositoryId: ORIGINAL_SCOPE.repositoryId, headSha: 'b'.repeat(40) },
          [record({ runId: 1002, headSha: 'b'.repeat(40) })],
          null,
          true,
        );
      },
    };

    await expect(readPipelineRunHistoryPages(request)).rejects.toThrowError(
      new PipelineRunHistoryError('invalid_scope'),
    );
    expect(calls).toBe(2);
  });

  it('reads each page scope and pagination field once per page', async () => {
    let scopeReads = 0;
    let recordsReads = 0;
    let nextCursorReads = 0;
    let completeReads = 0;

    const result = await readPipelineRunHistoryPages({
      scope: ORIGINAL_SCOPE,
      workflowIds: [ORIGINAL_WORKFLOW],
      readPage: async () => ({
        get scope() {
          scopeReads += 1;
          return scopeReads === 1 ? ORIGINAL_SCOPE : REPLACEMENT_SCOPE;
        },
        get records() {
          recordsReads += 1;
          return recordsReads === 1 ? [record()] : [];
        },
        get nextCursor() {
          nextCursorReads += 1;
          return nextCursorReads === 1 ? null : 'unexpected-cursor';
        },
        get complete() {
          completeReads += 1;
          return completeReads === 1;
        },
      }),
    });

    expect(scopeReads).toBe(1);
    expect(recordsReads).toBe(1);
    expect(nextCursorReads).toBe(1);
    expect(completeReads).toBe(1);
    expect(result.status).toBe('completed');
    expect(result.truncated).toBe(false);
    expect(result.workflows[0]!.runs).toHaveLength(1);
  });

  it('retains old-head exclusion and the page budget with bound requests', async () => {
    let calls = 0;
    const request: {
      scope: PipelineRunScope;
      workflowIds: string[];
      readPage: (cursor: string | null) => Promise<PipelineRunHistoryPage>;
    } = {
      scope: { ...ORIGINAL_SCOPE },
      workflowIds: [ORIGINAL_WORKFLOW],
      readPage: async () => {
        calls += 1;
        if (calls === 1) {
          request.scope = { ...REPLACEMENT_SCOPE };
          request.workflowIds = [REPLACEMENT_WORKFLOW];
          return page(
            ORIGINAL_SCOPE,
            [record({ runId: 1001 }), record({ runId: 1002, headSha: 'b'.repeat(40) })],
            'cursor-1',
            false,
          );
        }
        return page(ORIGINAL_SCOPE, [], `cursor-${calls}`, false);
      },
    };

    const result = await readPipelineRunHistoryPages(request as PipelineRunHistoryPagesRequest);

    expect(calls).toBe(PIPELINE_RUN_HISTORY_MAX_PAGES);
    expect(result.scope).toEqual(ORIGINAL_SCOPE);
    expect(result.truncated).toBe(true);
    expect(result.status).toBe('incomplete');
    expect(result.ignoredOtherHeadCount).toBe(1);
    expect(result.workflows.map(({ workflowId }) => workflowId)).toEqual([ORIGINAL_WORKFLOW]);
    expect(result.workflows[0]!.runs.map(({ runId }) => runId)).toEqual([1001]);
  });

  it('rejects null scope and non-array workflowIds before invoking the reader', async () => {
    let called = false;
    await expect(
      readPipelineRunHistoryPages({
        scope: null as unknown as PipelineRunScope,
        workflowIds: [ORIGINAL_WORKFLOW],
        readPage: async () => {
          called = true;
          return page(ORIGINAL_SCOPE, [], null, true);
        },
      }),
    ).rejects.toThrowError(new PipelineRunHistoryError('invalid_scope'));
    expect(called).toBe(false);

    await expect(
      readPipelineRunHistoryPages({
        scope: ORIGINAL_SCOPE,
        workflowIds: 'not-an-array' as unknown as string[],
        readPage: async () => {
          called = true;
          return page(ORIGINAL_SCOPE, [], null, true);
        },
      }),
    ).rejects.toThrowError(new PipelineRunHistoryError('invalid_input'));
    expect(called).toBe(false);
  });
});
