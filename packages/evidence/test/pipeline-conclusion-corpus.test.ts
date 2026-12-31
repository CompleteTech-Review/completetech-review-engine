import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  projectPipelineRunHistory,
  type PipelineRunHistoryRecord,
  type PipelineRunScope,
} from '../src/pipeline-run-history.js';
import {
  readPipelineRunHistoryPages,
  type PipelineRunHistoryPage,
} from '../src/pipeline-history-pages.js';

interface Label {
  workflowId: string;
  runId: number;
  attempt: number;
  status: 'completed';
  conclusion: string;
}

interface FixturePage {
  cursor: string | null;
  nextCursor: string | null;
  complete: boolean;
  records: (Omit<PipelineRunHistoryRecord, keyof PipelineRunScope> & { headSha?: string })[];
}

interface Case {
  id: string;
  pages: FixturePage[];
  expected: Label[];
  expectedStatus: 'pending' | 'completed' | 'incomplete';
  expectedCounts: { deduplicated: number; otherHead: number; unrelatedWorkflow: number };
  unavailable: { workflowId?: string; runId?: number; reason: string }[];
}

interface Corpus {
  scope: PipelineRunScope;
  workflowIds: string[];
  cases: Case[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/pipeline-conclusion-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;

function same(left: object, right: object): boolean {
  return (
    JSON.stringify(Object.entries(left).sort()) === JSON.stringify(Object.entries(right).sort())
  );
}

function score(actual: readonly Label[], expected: readonly Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => same(observation, label));
    if (index >= 0) {
      truePositives += 1;
      remaining.splice(index, 1);
    }
  }
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : expected.length ? null : 1,
    recall: expected.length ? truePositives / expected.length : actual.length ? null : 1,
  };
}

function recordsFor(item: Case): PipelineRunHistoryRecord[] {
  return item.pages.flatMap((page) =>
    page.records.map((record) => ({ ...corpus.scope, ...record })),
  );
}

function observations(
  projection: Awaited<ReturnType<typeof readPipelineRunHistoryPages>>,
): Label[] {
  return projection.workflows.flatMap((workflow) =>
    workflow.runs.flatMap((run) => {
      if (run.state !== 'completed' || run.latestAttempt.status !== 'completed') return [];
      return [
        {
          workflowId: run.workflowId,
          runId: run.runId,
          attempt: run.latestAttempt.attempt,
          status: run.latestAttempt.status,
          conclusion: run.latestAttempt.conclusion!,
        },
      ];
    }),
  );
}

async function replay(item: Case) {
  const pageByCursor = new Map(item.pages.map((page) => [page.cursor, page]));
  const calls: (string | null)[] = [];
  const projection = await readPipelineRunHistoryPages({
    scope: corpus.scope,
    workflowIds: corpus.workflowIds,
    readPage: async (cursor) => {
      calls.push(cursor);
      const fixture = pageByCursor.get(cursor);
      if (!fixture) throw new Error('fixture has no page for cursor');
      const records = fixture.records.map((record) => ({ ...corpus.scope, ...record }));
      return {
        scope: corpus.scope,
        records,
        nextCursor: fixture.nextCursor,
        complete: fixture.complete,
      } satisfies PipelineRunHistoryPage;
    },
  });
  return { projection, calls };
}

describe('pipeline conclusion corpus v1', () => {
  it('replays injected pages and one-to-one matches independently authored final-attempt labels', async () => {
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'completed-conclusions-mixed-history',
      'pending-rerun-after-success',
      'truncated-history',
    ]);
    const allObserved: Label[] = [];
    const allExpected: Label[] = [];

    for (const item of corpus.cases) {
      const { projection } = await replay(item);
      const actual = observations(projection);
      expect(projection.status, item.id).toBe(item.expectedStatus);
      expect(projection.deduplicatedCount, item.id).toBe(item.expectedCounts.deduplicated);
      expect(projection.ignoredOtherHeadCount, item.id).toBe(item.expectedCounts.otherHead);
      expect(projection.ignoredUnrelatedWorkflowCount, item.id).toBe(
        item.expectedCounts.unrelatedWorkflow,
      );
      const metrics = score(actual, item.expected);
      expect(metrics, item.id).toMatchObject({ extras: 0, misses: 0 });

      if (item.id === 'pending-rerun-after-success') {
        expect(projection.workflows[0]!.runs[0]!.latestAttempt).toEqual({
          attempt: 2,
          status: 'in_progress',
          conclusion: null,
        });
        expect(item.unavailable).toEqual([
          {
            workflowId: '.github/workflows/build.yml',
            runId: 2201,
            reason: 'latest-attempt-pending',
          },
        ]);
      }
      if (item.id === 'truncated-history') {
        expect(projection.truncated).toBe(true);
        expect(item.unavailable).toEqual([{ reason: 'whole-history-completion-unproven' }]);
      }

      allObserved.push(...actual);
      allExpected.push(...item.expected);
      console.info(`${item.id}: ${JSON.stringify(metrics)}`);
    }

    const totals = score(allObserved, allExpected);
    expect(totals).toMatchObject({ truePositives: 12, extras: 0, misses: 0 });
    expect(totals.precision).toBe(1);
    expect(totals.recall).toBe(1);
    console.info(`overall: ${JSON.stringify(totals)}`);
  });

  it('is order independent and rejects a deliberately incorrect conclusion label', async () => {
    const item = corpus.cases[0]!;
    const expected = recordsFor(item);
    const forward = projectPipelineRunHistory({
      scope: corpus.scope,
      workflowIds: corpus.workflowIds,
      records: expected,
    });
    const reverse = projectPipelineRunHistory({
      scope: corpus.scope,
      workflowIds: [...corpus.workflowIds].reverse(),
      records: [...expected].reverse(),
    });
    expect(reverse).toEqual(forward);

    const actual = observations(forward);
    const perturbed = item.expected.map((label, index) =>
      index === 0 ? { ...label, conclusion: 'success' } : label,
    );
    expect(score(actual, perturbed)).toMatchObject({ extras: 1, misses: 1 });
  });

  it('requires explicit terminal page completion before reporting completed history', async () => {
    const item = corpus.cases[0]!;
    const result = await readPipelineRunHistoryPages({
      scope: corpus.scope,
      workflowIds: corpus.workflowIds,
      readPage: async (cursor) => {
        const fixture = item.pages.find((page) => page.cursor === cursor)!;
        return {
          scope: corpus.scope,
          records: fixture.records.map((record) => ({ ...corpus.scope, ...record })),
          nextCursor: fixture.nextCursor,
          complete: cursor === null ? false : false,
        };
      },
    });
    expect(result.status).toBe('incomplete');
    expect(result.truncated).toBe(true);
    expect(observations(result).find(({ conclusion }) => conclusion === 'failure')).toMatchObject({
      conclusion: 'failure',
    });
  });
});
