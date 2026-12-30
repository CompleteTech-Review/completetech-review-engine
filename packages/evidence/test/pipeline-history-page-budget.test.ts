import { describe, expect, it } from 'vitest';
import {
  PIPELINE_RUN_HISTORY_MAX_PAGES,
  readPipelineRunHistoryPages,
  type PipelineRunHistoryPage,
} from '../src/pipeline-history-pages.js';
import type { PipelineRunHistoryRecord, PipelineRunScope } from '../src/pipeline-run-history.js';

const SCOPE: PipelineRunScope = { repositoryId: 42, headSha: 'a'.repeat(40) };
const WORKFLOW = '.github/workflows/ci.yml';

function record(runId: number): PipelineRunHistoryRecord {
  return {
    ...SCOPE,
    workflowId: WORKFLOW,
    runId,
    attempt: 1,
    status: 'completed',
    conclusion: 'success',
  };
}

function page(
  records: readonly PipelineRunHistoryRecord[],
  nextCursor: string | null,
  complete: boolean,
): PipelineRunHistoryPage {
  return { scope: SCOPE, records, nextCursor, complete };
}

describe('readPipelineRunHistoryPages page budget', () => {
  it('stops after the finite budget when distinct empty pages keep continuing', async () => {
    let calls = 0;
    const result = await readPipelineRunHistoryPages({
      scope: SCOPE,
      workflowIds: [WORKFLOW],
      readPage: async () => {
        calls += 1;
        return page([], `cursor-${calls}`, false);
      },
    });

    expect(calls).toBe(PIPELINE_RUN_HISTORY_MAX_PAGES);
    expect(result.truncated).toBe(true);
    expect(result.status).toBe('incomplete');
  });

  it('accepts explicit terminal confirmation on the final allowed page', async () => {
    let calls = 0;
    const result = await readPipelineRunHistoryPages({
      scope: SCOPE,
      workflowIds: [WORKFLOW],
      readPage: async (cursor) => {
        calls += 1;
        return page(
          [],
          calls === PIPELINE_RUN_HISTORY_MAX_PAGES ? null : `cursor-${cursor ?? 0}`,
          calls === PIPELINE_RUN_HISTORY_MAX_PAGES,
        );
      },
    });

    expect(calls).toBe(PIPELINE_RUN_HISTORY_MAX_PAGES);
    expect(result.truncated).toBe(false);
    expect(result.status).toBe('missing');
  });

  it('preserves earlier attempts when later empty pages exhaust the budget', async () => {
    let calls = 0;
    const result = await readPipelineRunHistoryPages({
      scope: SCOPE,
      workflowIds: [WORKFLOW],
      readPage: async () => {
        calls += 1;
        return calls === 1
          ? page([record(1001)], 'cursor-1', false)
          : page([], `cursor-${calls}`, false);
      },
    });

    expect(calls).toBe(PIPELINE_RUN_HISTORY_MAX_PAGES);
    expect(result.truncated).toBe(true);
    expect(result.workflows[0]!.runs.map(({ runId }) => runId)).toEqual([1001]);
  });

  it('checks remaining capacity before traversing an oversized page', async () => {
    let traversed = false;
    const oversized = new Proxy(new Array(501) as PipelineRunHistoryRecord[], {
      get(target, property, receiver) {
        if (property !== 'length') traversed = true;
        return Reflect.get(target, property, receiver);
      },
    });

    await expect(
      readPipelineRunHistoryPages({
        scope: SCOPE,
        workflowIds: [WORKFLOW],
        readPage: async () => page(oversized, 'next', false),
      }),
    ).rejects.toThrow('size_limit');
    expect(traversed).toBe(false);
  });
});
