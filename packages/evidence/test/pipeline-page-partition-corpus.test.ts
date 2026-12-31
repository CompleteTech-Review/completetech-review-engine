import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  readPipelineRunHistoryPages,
  type PipelineRunHistoryPage,
} from '../src/pipeline-history-pages.js';
import {
  PipelineRunHistoryError,
  projectPipelineRunHistory,
  type PipelineRunHistoryErrorReason,
  type PipelineRunHistoryProjection,
  type PipelineRunHistoryRecord,
  type PipelineRunScope,
} from '../src/pipeline-run-history.js';

interface ExpectedProjection {
  status: PipelineRunHistoryProjection['status'];
  truncated: boolean;
  deduplicatedCount: number;
  ignoredOtherHeadCount: number;
  ignoredUnrelatedWorkflowCount: number;
  workflows: PipelineRunHistoryProjection['workflows'];
}

interface ProjectionCase {
  id: string;
  kind: 'projection';
  description: string;
  records: PipelineRunHistoryRecord[];
  expected: ExpectedProjection;
}

interface ErrorCase {
  id: string;
  kind: 'error';
  description: string;
  records: PipelineRunHistoryRecord[];
  expectedError: {
    name: string;
    reason: PipelineRunHistoryErrorReason;
  };
}

interface InterruptedCase {
  id: string;
  kind: 'interrupted';
  description: string;
  splitAfter: number;
  records: PipelineRunHistoryRecord[];
  expectedFull: ExpectedProjection;
  expectedInterrupted: ExpectedProjection;
}

type CorpusCase = ProjectionCase | ErrorCase | InterruptedCase;

interface CorpusFile {
  schemaVersion: number;
  name: string;
  description: string;
  scope: PipelineRunScope;
  workflowIds: string[];
  cases: CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/pipeline-page-partition-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

function loadCorpus(): CorpusFile {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as CorpusFile;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.name).toBe('pipeline-page-partition-corpus-v1');
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

/** Enumerates every contiguous partition (2^(n-1) splits) of a non-empty record list. */
function everyPartition<T>(items: readonly T[]): T[][][] {
  if (items.length === 0) return [[]];
  const partitions: T[][][] = [];
  const boundaryCount = items.length - 1;
  const total = 1 << boundaryCount;
  for (let mask = 0; mask < total; mask += 1) {
    const pages: T[][] = [];
    let current: T[] = [items[0]!];
    for (let index = 1; index < items.length; index += 1) {
      if ((mask & (1 << (index - 1))) !== 0) {
        pages.push(current);
        current = [];
      }
      current.push(items[index]!);
    }
    pages.push(current);
    partitions.push(pages);
  }
  return partitions;
}

function pageReader(
  scope: PipelineRunScope,
  pages: readonly (readonly PipelineRunHistoryRecord[])[],
): (cursor: string | null) => Promise<PipelineRunHistoryPage> {
  return async (cursor) => {
    const index = cursor === null ? 0 : Number(cursor);
    const records = pages[index]!;
    const isLast = index === pages.length - 1;
    return {
      scope,
      records,
      nextCursor: isLast ? null : String(index + 1),
      complete: isLast,
    };
  };
}

function expectedWithScope(
  scope: PipelineRunScope,
  expected: ExpectedProjection,
): PipelineRunHistoryProjection {
  return {
    scope,
    ...expected,
  };
}

describe('PipelineGuard page-partition corpus v1', () => {
  it('matches independent labels and the single-inventory projection across every split', async () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find(
      (entry): entry is ProjectionCase =>
        entry.id === 'interleaved-out-of-order-old-head-duplicate',
    )!;
    const expected = expectedWithScope(corpus.scope, item.expected);

    const single = projectPipelineRunHistory({
      scope: corpus.scope,
      workflowIds: corpus.workflowIds,
      records: item.records,
    });
    expect(single).toEqual(expected);

    const partitions = everyPartition(item.records);
    expect(partitions).toHaveLength(128);

    let boundaryDuplicateSplits = 0;
    for (let index = 0; index < partitions.length; index += 1) {
      const pages = partitions[index]!;
      const containsSplitBetweenDuplicates = pages.some(
        (pageRecords, pageIndex) =>
          pageIndex < pages.length - 1 &&
          pageRecords[pageRecords.length - 1]?.workflowId === '.github/workflows/deploy.yml' &&
          pageRecords[pageRecords.length - 1]?.runId === 601 &&
          pageRecords[pageRecords.length - 1]?.attempt === 2 &&
          pages[pageIndex + 1]![0]?.workflowId === '.github/workflows/deploy.yml' &&
          pages[pageIndex + 1]![0]?.runId === 601 &&
          pages[pageIndex + 1]![0]?.attempt === 2,
      );
      if (containsSplitBetweenDuplicates) {
        boundaryDuplicateSplits += 1;
      }

      const paged = await readPipelineRunHistoryPages({
        scope: corpus.scope,
        workflowIds: corpus.workflowIds,
        readPage: pageReader(corpus.scope, pages),
      });

      expect(paged, `partition ${index} vs independent labels`).toEqual(expected);
      expect(paged, `partition ${index} vs single inventory`).toEqual(single);
    }

    expect(boundaryDuplicateSplits).toBe(64);
  });

  it('rejects a genuinely conflicting attempt identically across every split', async () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find(
      (entry): entry is ErrorCase => entry.id === 'conflicting-attempt',
    )!;
    const expectedError = new PipelineRunHistoryError(item.expectedError.reason);

    expect(() =>
      projectPipelineRunHistory({
        scope: corpus.scope,
        workflowIds: corpus.workflowIds,
        records: item.records,
      }),
    ).toThrowError(expectedError);

    const partitions = everyPartition(item.records);
    expect(partitions).toHaveLength(8);

    for (let index = 0; index < partitions.length; index += 1) {
      const pages = partitions[index]!;
      await expect(
        readPipelineRunHistoryPages({
          scope: corpus.scope,
          workflowIds: corpus.workflowIds,
          readPage: pageReader(corpus.scope, pages),
        }),
        `partition ${index}`,
      ).rejects.toThrowError(expectedError);
    }
  });

  it('marks interrupted continuations incomplete even when the observed prefix looks successful', async () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find(
      (entry): entry is InterruptedCase => entry.id === 'interrupted-continuation-looks-successful',
    )!;
    const prefix = item.records.slice(0, item.splitAfter);
    const fullExpected = expectedWithScope(corpus.scope, item.expectedFull);
    const interruptedExpected = expectedWithScope(corpus.scope, item.expectedInterrupted);

    const single = projectPipelineRunHistory({
      scope: corpus.scope,
      workflowIds: corpus.workflowIds,
      records: item.records,
    });
    expect(single).toEqual(fullExpected);

    const readerError = await readPipelineRunHistoryPages({
      scope: corpus.scope,
      workflowIds: corpus.workflowIds,
      readPage: async (cursor) => {
        if (cursor === null) {
          return {
            scope: corpus.scope,
            records: prefix,
            nextCursor: 'page-2',
            complete: false,
          };
        }
        throw new Error('offline continuation interrupted');
      },
    });
    expect(readerError).toEqual(interruptedExpected);
    expect(readerError.status).not.toBe('completed');

    const repeatedCursor = await readPipelineRunHistoryPages({
      scope: corpus.scope,
      workflowIds: corpus.workflowIds,
      readPage: async () => ({
        scope: corpus.scope,
        records: prefix,
        nextCursor: 'page-2',
        complete: false,
      }),
    });
    expect(repeatedCursor.status).toBe('incomplete');
    expect(repeatedCursor.truncated).toBe(true);
    expect(repeatedCursor.deduplicatedCount).toBe(prefix.length);

    const missingTerminal = await readPipelineRunHistoryPages({
      scope: corpus.scope,
      workflowIds: corpus.workflowIds,
      readPage: async () => ({
        scope: corpus.scope,
        records: prefix,
        nextCursor: null,
        complete: false,
      }),
    });
    expect(missingTerminal).toEqual(interruptedExpected);
    expect(missingTerminal.status).not.toBe('completed');
  });

  it('proves the corpus labels reject a perturbed final attempt', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find(
      (entry): entry is ProjectionCase =>
        entry.id === 'interleaved-out-of-order-old-head-duplicate',
    )!;
    const single = projectPipelineRunHistory({
      scope: corpus.scope,
      workflowIds: corpus.workflowIds,
      records: item.records,
    });
    const perturbed = expectedWithScope(corpus.scope, {
      ...item.expected,
      workflows: item.expected.workflows.map((workflow) =>
        workflow.workflowId === '.github/workflows/build.yml'
          ? {
              ...workflow,
              runs: workflow.runs.map((run) => ({ ...run, conclusion: 'failure' as const })),
            }
          : workflow,
      ),
    });
    expect(single).not.toEqual(perturbed);
  });
});
