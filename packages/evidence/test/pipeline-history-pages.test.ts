import { describe, expect, it } from 'vitest';
import {
  PIPELINE_RUN_HISTORY_MAX_RECORDS,
  PipelineRunHistoryError,
  type PipelineRunHistoryRecord,
  type PipelineRunScope,
} from '../src/pipeline-run-history.js';
import {
  readPipelineRunHistoryPages,
  type PipelineRunHistoryPage,
} from '../src/pipeline-history-pages.js';

const SCOPE: PipelineRunScope = { repositoryId: 42, headSha: 'a'.repeat(40) };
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

function page(
  records: readonly PipelineRunHistoryRecord[],
  nextCursor: string | null,
  complete: boolean,
): PipelineRunHistoryPage {
  return { scope: SCOPE, records, nextCursor, complete };
}

describe('readPipelineRunHistoryPages', () => {
  it('joins retries across pages in attempt order', async () => {
    const result = await readPipelineRunHistoryPages({
      scope: SCOPE,
      workflowIds: [WORKFLOW],
      readPage: async (cursor) =>
        cursor === null
          ? page([record({ attempt: 1 })], 'next', false)
          : page([record({ attempt: 2, conclusion: 'success' })], null, true),
    });

    expect(result.status).toBe('completed');
    expect(result.workflows[0]!.runs[0]!.attempts.map(({ attempt }) => attempt)).toEqual([1, 2]);
  });

  it('deduplicates overlapping attempts and rejects contradictory duplicates', async () => {
    const duplicate = await readPipelineRunHistoryPages({
      scope: SCOPE,
      workflowIds: [WORKFLOW],
      readPage: async (cursor) =>
        cursor === null ? page([record()], 'next', false) : page([record()], null, true),
    });
    expect(duplicate.deduplicatedCount).toBe(1);

    await expect(
      readPipelineRunHistoryPages({
        scope: SCOPE,
        workflowIds: [WORKFLOW],
        readPage: async (cursor) =>
          cursor === null
            ? page([record()], 'next', false)
            : page([record({ conclusion: 'success' })], null, true),
      }),
    ).rejects.toThrowError(new PipelineRunHistoryError('conflicting_duplicate'));
  });

  it('excludes old-head rows while keeping history complete when final page is explicit', async () => {
    const result = await readPipelineRunHistoryPages({
      scope: SCOPE,
      workflowIds: [WORKFLOW],
      readPage: async () =>
        page([record(), record({ runId: 1002, headSha: 'b'.repeat(40) })], null, true),
    });

    expect(result.status).toBe('completed');
    expect(result.ignoredOtherHeadCount).toBe(1);
    expect(result.workflows[0]!.runs).toHaveLength(1);
  });

  it('snapshots a reused reader buffer before requesting the next page', async () => {
    const buffer: PipelineRunHistoryRecord[] = [];
    const result = await readPipelineRunHistoryPages({
      scope: SCOPE,
      workflowIds: [WORKFLOW],
      readPage: async (cursor) => {
        buffer.splice(
          0,
          buffer.length,
          record({
            runId: cursor === null ? 1001 : 1002,
            attempt: 1,
          }),
        );
        return page(buffer, cursor === null ? 'next' : null, cursor !== null);
      },
    });

    expect(result.status).toBe('completed');
    expect(result.workflows[0]!.runs.map(({ runId }) => runId)).toEqual([1001, 1002]);
  });

  it('marks missing finals, failed reads and repeated cursors incomplete', async () => {
    const missingFinal = await readPipelineRunHistoryPages({
      scope: SCOPE,
      workflowIds: [WORKFLOW],
      readPage: async () => page([record()], null, false),
    });
    expect(missingFinal.status).toBe('incomplete');

    const failedRead = await readPipelineRunHistoryPages({
      scope: SCOPE,
      workflowIds: [WORKFLOW],
      readPage: async () => {
        throw new Error('offline reader failure');
      },
    });
    expect(failedRead.status).toBe('incomplete');
    expect(failedRead.truncated).toBe(true);

    let calls = 0;
    const repeatedCursor = await readPipelineRunHistoryPages({
      scope: SCOPE,
      workflowIds: [WORKFLOW],
      readPage: async () => {
        calls += 1;
        return page([record({ runId: 1000 + calls })], 'same', false);
      },
    });
    expect(repeatedCursor.status).toBe('incomplete');
    expect(calls).toBe(2);
  });

  it('binds each page to the requested repository and head', async () => {
    await expect(
      readPipelineRunHistoryPages({
        scope: SCOPE,
        workflowIds: [WORKFLOW],
        readPage: async () => ({
          ...page([], null, true),
          scope: { repositoryId: 43, headSha: SCOPE.headSha },
        }),
      }),
    ).rejects.toThrowError(new PipelineRunHistoryError('invalid_scope'));
  });

  it('enforces the existing total record limit across pages', async () => {
    const records = Array.from({ length: PIPELINE_RUN_HISTORY_MAX_RECORDS / 2 + 1 }, (_, index) =>
      record({ runId: 2000 + index }),
    );
    await expect(
      readPipelineRunHistoryPages({
        scope: SCOPE,
        workflowIds: [WORKFLOW],
        readPage: async (cursor) =>
          cursor === null ? page(records, 'next', false) : page(records, null, true),
      }),
    ).rejects.toThrowError(new PipelineRunHistoryError('size_limit'));
  });
});
