import { describe, expect, it } from 'vitest';
import {
  readPipelineRunHistoryPages,
  type PipelineRunHistoryPage,
} from '../src/pipeline-history-pages.js';
import type {
  PipelineRunConclusion,
  PipelineRunHistoryProjection,
  PipelineRunHistoryRecord,
  PipelineRunScope,
} from '../src/pipeline-run-history.js';

const SCOPE: PipelineRunScope = { repositoryId: 42, headSha: 'a'.repeat(40) };
const CI = '.github/workflows/ci.yml';
const DEPLOY = '.github/workflows/deploy.yml';
const ABSENT = '.github/workflows/release.yml';
const WORKFLOWS = [CI, DEPLOY, ABSENT];

type RunLabel = {
  workflowId: string;
  runId: number;
  outcome: PipelineRunConclusion | 'pending';
};
type WorkflowLabel = {
  workflowId: string;
  outcome: 'completed' | 'pending' | 'missing' | 'incomplete';
};

const record = (
  workflowId: string,
  runId: number,
  attempt: number,
  status: PipelineRunHistoryRecord['status'],
  conclusion: PipelineRunHistoryRecord['conclusion'],
  headSha = SCOPE.headSha,
): PipelineRunHistoryRecord => ({
  ...SCOPE,
  headSha,
  workflowId,
  runId,
  attempt,
  status,
  conclusion,
});

const PAGE_RECORDS: PipelineRunHistoryRecord[] = [
  record(CI, 101, 1, 'completed', 'failure'),
  record(CI, 101, 2, 'completed', 'success'),
  record(CI, 102, 1, 'completed', 'failure'),
  record(DEPLOY, 201, 1, 'completed', 'success'),
  record(DEPLOY, 201, 2, 'in_progress', null),
  record(DEPLOY, 202, 1, 'completed', 'success'),
  // This success is deliberately outside the requested head and cannot satisfy a label.
  record(CI, 401, 1, 'completed', 'success', 'b'.repeat(40)),
];

const WORKFLOW_LABELS: WorkflowLabel[] = [
  { workflowId: CI, outcome: 'completed' },
  { workflowId: DEPLOY, outcome: 'pending' },
  { workflowId: ABSENT, outcome: 'missing' },
];
const RUN_LABELS: RunLabel[] = [
  { workflowId: CI, runId: 101, outcome: 'success' },
  { workflowId: CI, runId: 102, outcome: 'failure' },
  { workflowId: DEPLOY, runId: 201, outcome: 'pending' },
  { workflowId: DEPLOY, runId: 202, outcome: 'success' },
];

function page(
  records: readonly PipelineRunHistoryRecord[],
  nextCursor: string | null,
  complete: boolean,
): PipelineRunHistoryPage {
  return { scope: SCOPE, records, nextCursor, complete };
}

async function readWithPageSize(pageSize: number): Promise<PipelineRunHistoryProjection> {
  const pages: PipelineRunHistoryRecord[][] = [];
  for (let offset = 0; offset < PAGE_RECORDS.length; offset += pageSize) {
    pages.push(PAGE_RECORDS.slice(offset, offset + pageSize));
  }
  return readPipelineRunHistoryPages({
    scope: SCOPE,
    workflowIds: WORKFLOWS,
    readPage: async (cursor) => {
      const index = cursor === null ? 0 : Number(cursor);
      const last = index === pages.length - 1;
      return page(pages[index]!, last ? null : String(index + 1), last);
    },
  });
}

function workflowOutcomes(result: PipelineRunHistoryProjection): WorkflowLabel[] {
  return result.workflows.map(({ workflowId, status }) => ({ workflowId, outcome: status }));
}

function runOutcomes(result: PipelineRunHistoryProjection): RunLabel[] {
  return result.workflows.flatMap(({ workflowId, runs }) =>
    runs.map(({ runId, state, conclusion }) => ({
      workflowId,
      runId,
      outcome: state === 'pending' ? 'pending' : conclusion!,
    })),
  );
}

function scoreCompleted(expected: readonly RunLabel[], result: PipelineRunHistoryProjection) {
  const actual = runOutcomes(result).filter(
    (item): item is RunLabel & { outcome: PipelineRunConclusion } => item.outcome !== 'pending',
  );
  const remaining = [...expected].filter((item) => item.outcome !== 'pending');
  let matches = 0;
  for (const observed of actual) {
    const index = remaining.findIndex(
      (label) =>
        label.workflowId === observed.workflowId &&
        label.runId === observed.runId &&
        label.outcome === observed.outcome,
    );
    if (index >= 0) {
      matches += 1;
      remaining.splice(index, 1);
    }
  }
  return { matches, misses: remaining.length, extraCompleted: actual.length - matches };
}

describe('PipelineGuard paged history evaluation corpus', () => {
  it('keeps independently labeled workflow and run outcomes stable across page boundaries', async () => {
    const baseline = await readWithPageSize(PAGE_RECORDS.length);
    expect(workflowOutcomes(baseline)).toEqual(WORKFLOW_LABELS);
    expect(runOutcomes(baseline)).toEqual(RUN_LABELS);
    expect(baseline.status).toBe('incomplete');
    expect(baseline.ignoredOtherHeadCount).toBe(1);
    expect(
      baseline.workflows.find(({ workflowId }) => workflowId === CI)?.runs[0]?.attempts,
    ).toEqual([
      { attempt: 1, status: 'completed', conclusion: 'failure' },
      { attempt: 2, status: 'completed', conclusion: 'success' },
    ]);
    expect(scoreCompleted(RUN_LABELS, baseline)).toEqual({
      matches: 3,
      misses: 0,
      extraCompleted: 0,
    });

    for (const pageSize of [1, 2, 3, 5]) {
      const projection = await readWithPageSize(pageSize);
      expect(workflowOutcomes(projection), `workflow labels with page size ${pageSize}`).toEqual(
        WORKFLOW_LABELS,
      );
      expect(runOutcomes(projection), `run labels with page size ${pageSize}`).toEqual(RUN_LABELS);
      expect(scoreCompleted(RUN_LABELS, projection)).toEqual({
        matches: 3,
        misses: 0,
        extraCompleted: 0,
      });
    }
  });

  it('counts wrong conclusions, missing runs, and extra completed conclusions by workflow and run', async () => {
    const result = await readWithPageSize(2);
    const wrongLabel = RUN_LABELS.map((label) =>
      label.workflowId === CI && label.runId === 101
        ? { ...label, outcome: 'failure' as const }
        : label,
    );
    expect(scoreCompleted(wrongLabel, result)).toEqual({
      matches: 2,
      misses: 1,
      extraCompleted: 1,
    });

    const absentRun = [
      ...RUN_LABELS,
      { workflowId: ABSENT, runId: 999, outcome: 'success' as const },
    ];
    expect(scoreCompleted(absentRun, result)).toEqual({ matches: 3, misses: 1, extraCompleted: 0 });
  });

  it('labels history truncated before explicit terminal confirmation as incomplete', async () => {
    const result = await readPipelineRunHistoryPages({
      scope: SCOPE,
      workflowIds: [CI],
      readPage: async () => page([record(CI, 501, 1, 'completed', 'success')], null, false),
    });
    expect(result.truncated).toBe(true);
    expect(result.status).toBe('incomplete');
    expect(workflowOutcomes(result)).toEqual([{ workflowId: CI, outcome: 'incomplete' }]);
    expect(runOutcomes(result)).toEqual([{ workflowId: CI, runId: 501, outcome: 'success' }]);
  });
});
