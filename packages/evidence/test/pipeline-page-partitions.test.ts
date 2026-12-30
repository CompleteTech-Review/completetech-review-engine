import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  PipelineRunHistoryError,
  type PipelineRunAttempt,
  type PipelineRunConclusion,
  type PipelineRunHistoryErrorReason,
  type PipelineRunHistoryProjection,
  type PipelineRunHistoryRecord,
  type PipelineRunHistoryStatus,
  type PipelineRunScope,
} from '../src/pipeline-run-history.js';
import {
  readPipelineRunHistoryPages,
  type PipelineRunHistoryPage,
} from '../src/pipeline-history-pages.js';

interface ExpectedRun {
  readonly runId: number;
  readonly state: 'pending' | 'completed';
  readonly conclusion: PipelineRunConclusion | null;
  readonly attempts: readonly PipelineRunAttempt[];
}

interface ExpectedWorkflow {
  readonly workflowId: string;
  readonly status: PipelineRunHistoryStatus;
  readonly runs: readonly ExpectedRun[];
}

interface ExpectedProjection {
  readonly status: PipelineRunHistoryStatus;
  readonly truncated: boolean;
  readonly deduplicatedCount: number;
  readonly ignoredOtherHeadCount: number;
  readonly ignoredUnrelatedWorkflowCount: number;
  readonly workflows: readonly ExpectedWorkflow[];
}

interface BaseCase {
  readonly id: string;
  readonly version: 1;
  readonly description: string;
  readonly scope: PipelineRunScope;
  readonly workflowIds: readonly string[];
  readonly records: readonly PipelineRunHistoryRecord[];
}

interface ProjectionCase extends BaseCase {
  readonly mode: 'complete' | 'interrupted';
  readonly interruptAfterRecords?: number;
  readonly expected: ExpectedProjection;
}

interface ErrorCase extends BaseCase {
  readonly mode: 'error';
  readonly expectedError: PipelineRunHistoryErrorReason;
}

type PartitionCase = ProjectionCase | ErrorCase;

interface Mismatch {
  readonly caseId: string;
  readonly partition: string;
  readonly field: string;
  readonly expected: unknown;
  readonly actual: unknown;
}

interface CaseScore {
  readonly caseId: string;
  readonly partitions: number;
  readonly matchedWorkflows: number;
  readonly totalWorkflows: number;
  readonly exactRate: number;
  readonly mismatches: readonly Mismatch[];
}

const directory = fileURLToPath(
  new URL('../../../fixtures/evaluation/pipeline-page-partitions-v1/', import.meta.url),
);
const expectedFiles = [
  'complete-inventory.json',
  'conflicting-duplicate-last-page.json',
  'interrupted-after-green-prefix.json',
];

function loadCases(): PartitionCase[] {
  const files = readdirSync(directory)
    .filter((name) => name.endsWith('.json'))
    .sort();
  expect(files).toEqual(expectedFiles);
  const cases = files.map(
    (name) => JSON.parse(readFileSync(`${directory}/${name}`, 'utf8')) as PartitionCase,
  );
  expect(new Set(cases.map(({ id }) => id)).size).toBe(cases.length);
  expect(cases.every(({ version }) => version === 1)).toBe(true);
  return cases;
}

/**
 * Generates every possible partition of `items` into contiguous non-empty pages
 * by enumerating all 2^(n - 1) subsets of internal page boundaries.
 */
function allPartitions<T>(items: readonly T[]): T[][][] {
  if (items.length === 0) return [[]];
  const boundaryCount = items.length - 1;
  const total = 1 << boundaryCount;
  const partitions: T[][][] = [];
  for (let mask = 0; mask < total; mask += 1) {
    const pages: T[][] = [];
    let start = 0;
    for (let index = 0; index < boundaryCount; index += 1) {
      if ((mask & (1 << index)) !== 0) {
        pages.push(items.slice(start, index + 1));
        start = index + 1;
      }
    }
    pages.push(items.slice(start));
    partitions.push(pages);
  }
  return partitions;
}

function partitionLabel(pages: readonly (readonly unknown[])[]): string {
  return `[${pages.map((page) => page.length).join(',')}]`;
}

function projectSnapshot(projection: PipelineRunHistoryProjection): ExpectedProjection {
  return {
    status: projection.status,
    truncated: projection.truncated,
    deduplicatedCount: projection.deduplicatedCount,
    ignoredOtherHeadCount: projection.ignoredOtherHeadCount,
    ignoredUnrelatedWorkflowCount: projection.ignoredUnrelatedWorkflowCount,
    workflows: projection.workflows.map((workflow) => ({
      workflowId: workflow.workflowId,
      status: workflow.status,
      runs: workflow.runs.map((run) => ({
        runId: run.runId,
        state: run.state,
        conclusion: run.conclusion,
        attempts: run.attempts.map((attempt) => ({
          attempt: attempt.attempt,
          status: attempt.status,
          conclusion: attempt.conclusion,
        })),
      })),
    })),
  };
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function scorePartition(
  caseId: string,
  partition: string,
  actual: ExpectedProjection,
  expected: ExpectedProjection,
): { matchedWorkflows: number; totalWorkflows: number; mismatches: Mismatch[] } {
  const mismatches: Mismatch[] = [];
  for (const field of [
    'status',
    'truncated',
    'deduplicatedCount',
    'ignoredOtherHeadCount',
    'ignoredUnrelatedWorkflowCount',
  ] as const) {
    if (actual[field] !== expected[field]) {
      mismatches.push({
        caseId,
        partition,
        field,
        expected: expected[field],
        actual: actual[field],
      });
    }
  }

  let matchedWorkflows = 0;
  const workflowIds = new Set([
    ...expected.workflows.map(({ workflowId }) => workflowId),
    ...actual.workflows.map(({ workflowId }) => workflowId),
  ]);
  for (const workflowId of [...workflowIds].sort()) {
    const expectedWorkflow = expected.workflows.find((item) => item.workflowId === workflowId);
    const actualWorkflow = actual.workflows.find((item) => item.workflowId === workflowId);
    if (expectedWorkflow && actualWorkflow && sameJson(actualWorkflow, expectedWorkflow)) {
      matchedWorkflows += 1;
    } else {
      mismatches.push({
        caseId,
        partition,
        field: `workflow:${workflowId}`,
        expected: expectedWorkflow ?? null,
        actual: actualWorkflow ?? null,
      });
    }
  }

  return {
    matchedWorkflows,
    totalWorkflows: expected.workflows.length,
    mismatches,
  };
}

function summarizeCaseScore(
  caseId: string,
  partitions: number,
  results: readonly {
    matchedWorkflows: number;
    totalWorkflows: number;
    mismatches: readonly Mismatch[];
  }[],
): CaseScore {
  const matchedWorkflows = results.reduce((sum, item) => sum + item.matchedWorkflows, 0);
  const totalWorkflows = results.reduce((sum, item) => sum + item.totalWorkflows, 0);
  const mismatches = results.flatMap((item) => item.mismatches);
  return {
    caseId,
    partitions,
    matchedWorkflows,
    totalWorkflows,
    exactRate: totalWorkflows > 0 ? matchedWorkflows / totalWorkflows : 1,
    mismatches,
  };
}

function makeReader(
  scope: PipelineRunScope,
  pages: readonly (readonly PipelineRunHistoryRecord[])[],
  interruptAfterPageCount?: number,
): (cursor: string | null) => Promise<PipelineRunHistoryPage> {
  return async (cursor: string | null) => {
    const index = cursor === null ? 0 : Number(cursor);
    if (interruptAfterPageCount !== undefined && index >= interruptAfterPageCount) {
      throw new Error('offline reader interrupted after green prefix');
    }
    const pageRecords = pages[index];
    if (pageRecords === undefined) {
      throw new Error(`unexpected cursor index ${index}`);
    }
    const isLast = index === pages.length - 1;
    return {
      scope,
      records: pageRecords,
      nextCursor: isLast ? null : String(index + 1),
      complete: isLast,
    };
  };
}

describe('PipelineGuard page partition evaluation v1', () => {
  it('matches independent labels across every possible page boundary of complete-inventory', async () => {
    const item = loadCases().find((entry) => entry.id === 'complete-inventory') as ProjectionCase;
    const partitions = allPartitions(item.records);
    expect(partitions).toHaveLength(1 << (item.records.length - 1));

    const results = [];
    for (const pages of partitions) {
      const projection = await readPipelineRunHistoryPages({
        scope: item.scope,
        workflowIds: item.workflowIds,
        readPage: makeReader(item.scope, pages),
      });
      const actual = projectSnapshot(projection);
      results.push(scorePartition(item.id, partitionLabel(pages), actual, item.expected));
    }

    const summary = summarizeCaseScore(item.id, partitions.length, results);
    console.info(`${item.id}: ${JSON.stringify(summary)}`);
    expect(summary.mismatches).toEqual([]);
    expect(summary.matchedWorkflows).toBe(partitions.length * item.expected.workflows.length);
    expect(summary.exactRate).toBe(1);
  });

  it('preserves exact states and conclusions when pages overlap with identical records', async () => {
    const item = loadCases().find((entry) => entry.id === 'complete-inventory') as ProjectionCase;
    const overlapWindows: { pages: PipelineRunHistoryRecord[][]; expectedDeduplicated: number }[] =
      [
        {
          // Sliding window of size 3 with step 2: overlaps at indices 2 and 4 (2 extra duplicates).
          pages: [item.records.slice(0, 3), item.records.slice(2, 5), item.records.slice(4, 7)],
          expectedDeduplicated: item.expected.deduplicatedCount + 2,
        },
        {
          // Sliding window of size 4 with step 2: overlaps at indices 2,3 and 4,5 (4 extra duplicates).
          pages: [item.records.slice(0, 4), item.records.slice(2, 6), item.records.slice(4, 7)],
          expectedDeduplicated: item.expected.deduplicatedCount + 4,
        },
      ];

    const results = [];
    for (const windowCase of overlapWindows) {
      const projection = await readPipelineRunHistoryPages({
        scope: item.scope,
        workflowIds: item.workflowIds,
        readPage: makeReader(item.scope, windowCase.pages),
      });
      const actual = projectSnapshot(projection);
      const expected: ExpectedProjection = {
        ...item.expected,
        deduplicatedCount: windowCase.expectedDeduplicated,
      };
      results.push(
        scorePartition(`${item.id}-overlap`, partitionLabel(windowCase.pages), actual, expected),
      );
    }

    const summary = summarizeCaseScore(`${item.id}-overlap`, overlapWindows.length, results);
    console.info(`${item.id}-overlap: ${JSON.stringify(summary)}`);
    expect(summary.mismatches).toEqual([]);
    expect(summary.exactRate).toBe(1);
  });

  it('contrasts complete inventory with an interrupted reader after a seemingly green prefix', async () => {
    const cases = loadCases();
    const completeCase = cases.find((entry) => entry.id === 'complete-inventory') as ProjectionCase;
    const interruptedCase = cases.find(
      (entry) => entry.id === 'interrupted-after-green-prefix',
    ) as ProjectionCase;
    const prefixLength = interruptedCase.interruptAfterRecords!;
    const prefix = interruptedCase.records.slice(0, prefixLength);
    const suffix = interruptedCase.records.slice(prefixLength);
    const prefixPartitions = allPartitions(prefix);
    expect(prefixPartitions).toHaveLength(1 << (prefix.length - 1));

    const results = [];
    for (const prefixPages of prefixPartitions) {
      const pages = [...prefixPages, suffix];
      const projection = await readPipelineRunHistoryPages({
        scope: interruptedCase.scope,
        workflowIds: interruptedCase.workflowIds,
        readPage: makeReader(interruptedCase.scope, pages, prefixPages.length),
      });
      const actual = projectSnapshot(projection);
      results.push(
        scorePartition(interruptedCase.id, partitionLabel(pages), actual, interruptedCase.expected),
      );
      expect(actual.status).not.toBe(completeCase.expected.status);
      expect(actual.truncated).toBe(true);
    }

    const summary = summarizeCaseScore(interruptedCase.id, prefixPartitions.length, results);
    console.info(`${interruptedCase.id}: ${JSON.stringify(summary)}`);
    expect(summary.mismatches).toEqual([]);
    expect(summary.exactRate).toBe(1);
  });

  it('rejects a conflicting duplicate on the last page across every page boundary', async () => {
    const item = loadCases().find(
      (entry) => entry.id === 'conflicting-duplicate-last-page',
    ) as ErrorCase;
    const partitions = allPartitions(item.records);
    expect(partitions).toHaveLength(1 << (item.records.length - 1));

    let matched = 0;
    for (const pages of partitions) {
      await expect(
        readPipelineRunHistoryPages({
          scope: item.scope,
          workflowIds: item.workflowIds,
          readPage: makeReader(item.scope, pages),
        }),
        `${item.id} ${partitionLabel(pages)}`,
      ).rejects.toThrowError(new PipelineRunHistoryError(item.expectedError));
      matched += 1;
    }

    console.info(
      `${item.id}: ${JSON.stringify({ caseId: item.id, partitions: partitions.length, matchedErrors: matched })}`,
    );
    expect(matched).toBe(partitions.length);
  });

  it('reports mismatches when workflow state, run identity, or retained conclusion differs', async () => {
    const item = loadCases().find((entry) => entry.id === 'complete-inventory') as ProjectionCase;
    const projection = await readPipelineRunHistoryPages({
      scope: item.scope,
      workflowIds: item.workflowIds,
      readPage: makeReader(item.scope, [item.records]),
    });
    const actual = projectSnapshot(projection);

    const perturbed: ExpectedProjection = {
      ...item.expected,
      workflows: item.expected.workflows.map((workflow) =>
        workflow.workflowId === '.github/workflows/ci.yml'
          ? {
              ...workflow,
              runs: workflow.runs.map((run) =>
                run.runId === 1001 ? { ...run, conclusion: 'success' } : run,
              ),
            }
          : { ...workflow, status: 'completed' },
      ),
    };

    const scored = scorePartition(item.id, '[7]', actual, perturbed);
    expect(scored.matchedWorkflows).toBe(0);
    expect(scored.totalWorkflows).toBe(2);
    expect(scored.mismatches.map(({ field }) => field)).toEqual([
      'workflow:.github/workflows/ci.yml',
      'workflow:.github/workflows/deploy.yml',
    ]);
  });
});
