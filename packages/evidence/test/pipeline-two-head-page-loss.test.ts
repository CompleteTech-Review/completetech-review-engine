import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  readPipelineRunHistoryPages,
  type PipelineRunHistoryPage,
} from '../src/pipeline-history-pages.js';
import type { PipelineRunHistoryRecord, PipelineRunScope } from '../src/pipeline-run-history.js';
import { comparePipelineWorkflowCoverageDelta } from '../src/pipeline-workflow-coverage-delta.js';

type FixtureRecord = Omit<PipelineRunHistoryRecord, 'repositoryId' | 'headSha'>;
type HeadFixture = { headSha: string; pages: { records: FixtureRecord[] }[] };
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  repositoryId: number;
  workflowIds: string[];
  heads: { before: HeadFixture; after: HeadFixture };
  labels: { retained: string[]; added: string[]; removed: string[]; neverObserved: string[] };
};
type Observation = { workflowId: string; change: 'lost' | 'new' | 'retained' | 'missing' };

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/pipeline-two-head-page-loss-v1/corpus.json',
    import.meta.url,
  ),
);

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('pipeline-two-head-page-loss-v1');
  return corpus;
}

function scriptedReader(
  head: HeadFixture,
  repositoryId: number,
  truncated: boolean,
): {
  scope: PipelineRunScope;
  readPage: (cursor: string | null) => Promise<PipelineRunHistoryPage>;
  calls: () => number;
} {
  const scope = { repositoryId, headSha: head.headSha };
  let callCount = 0;
  return {
    scope,
    calls: () => callCount,
    readPage: async (cursor) => {
      callCount += 1;
      const index = cursor === null ? 0 : cursor === 'page-2' ? 1 : -1;
      if (index < 0 || (truncated && index > 0) || index >= head.pages.length) {
        throw new Error('scripted reader received an unexpected cursor');
      }
      const finalPage = index === head.pages.length - 1;
      return {
        scope,
        records: head.pages[index]!.records.map((record) => ({ ...scope, ...record })),
        nextCursor: finalPage || truncated ? null : 'page-2',
        complete: finalPage && !truncated,
      };
    },
  };
}

function score(labels: readonly Observation[], actual: readonly Observation[]) {
  const remaining = [...labels];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex(
      (label) => label.workflowId === item.workflowId && label.change === item.change,
    );
    if (index >= 0) {
      remaining.splice(index, 1);
      truePositives += 1;
    }
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: labels.length ? truePositives / labels.length : null,
  };
}

describe('PipelineGuard two-head page-loss corpus v1', () => {
  it('feeds independent readers into the comparison and labels every truncation combination', async () => {
    const corpus = loadCorpus();
    const expected = new Map([
      [
        'complete/complete',
        {
          complete: true,
          lost: ['removed.yml'],
          added: ['added.yml'],
          retained: ['retained.yml'],
          missing: ['never-observed.yml'],
        },
      ],
      [
        'truncated/complete',
        {
          complete: false,
          lost: [],
          added: ['added.yml', 'retained.yml'],
          retained: [],
          missing: ['never-observed.yml', 'removed.yml'],
        },
      ],
      [
        'complete/truncated',
        {
          complete: false,
          lost: [],
          added: ['added.yml'],
          retained: [],
          missing: ['never-observed.yml', 'removed.yml', 'retained.yml'],
        },
      ],
      [
        'truncated/truncated',
        {
          complete: false,
          lost: [],
          added: ['added.yml'],
          retained: [],
          missing: ['never-observed.yml', 'removed.yml', 'retained.yml'],
        },
      ],
    ]);
    const completeLossLabels: Observation[] = [
      ...corpus.labels.removed.map((workflowId) => ({ workflowId, change: 'lost' as const })),
    ];
    const completeLossObservations: Observation[] = [];
    let withheldLossComparisons = 0;

    for (const beforeTruncated of [false, true]) {
      for (const afterTruncated of [false, true]) {
        const beforeReader = scriptedReader(
          corpus.heads.before,
          corpus.repositoryId,
          beforeTruncated,
        );
        const afterReader = scriptedReader(corpus.heads.after, corpus.repositoryId, afterTruncated);
        const before = await readPipelineRunHistoryPages({
          scope: beforeReader.scope,
          workflowIds: corpus.workflowIds,
          readPage: beforeReader.readPage,
        });
        const after = await readPipelineRunHistoryPages({
          scope: afterReader.scope,
          workflowIds: corpus.workflowIds,
          readPage: afterReader.readPage,
        });
        const delta = comparePipelineWorkflowCoverageDelta({ before, after });
        const key = `${beforeTruncated ? 'truncated' : 'complete'}/${afterTruncated ? 'truncated' : 'complete'}`;
        const truth = expected.get(key)!;

        expect(delta.historyComplete, key).toBe(truth.complete);
        expect(delta.lostWorkflowIds, key).toEqual(truth.lost);
        expect(delta.newlyObservedWorkflowIds, key).toEqual(truth.added);
        expect(delta.retainedWorkflowIds, key).toEqual(truth.retained);
        expect(
          delta.entries
            .filter(({ change }) => change === 'missing')
            .map(({ workflowId }) => workflowId),
          key,
        ).toEqual(truth.missing);
        expect(before.truncated).toBe(beforeTruncated);
        expect(after.truncated).toBe(afterTruncated);
        expect(beforeReader.calls()).toBe(beforeTruncated ? 1 : 2);
        expect(afterReader.calls()).toBe(afterTruncated ? 1 : 2);

        if (delta.historyComplete) {
          completeLossObservations.push(
            ...delta.lostWorkflowIds.map((workflowId) => ({ workflowId, change: 'lost' as const })),
          );
        } else if (corpus.labels.removed.length > 0) {
          withheldLossComparisons += 1;
        }
      }
    }

    expect(score(completeLossLabels, completeLossObservations)).toEqual({
      truePositives: 1,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(withheldLossComparisons).toBe(3);
  });

  it('rejects a deliberately wrong workflow identity in complete-history scoring', async () => {
    const corpus = loadCorpus();
    const beforeReader = scriptedReader(corpus.heads.before, corpus.repositoryId, false);
    const afterReader = scriptedReader(corpus.heads.after, corpus.repositoryId, false);
    const before = await readPipelineRunHistoryPages({
      scope: beforeReader.scope,
      workflowIds: corpus.workflowIds,
      readPage: beforeReader.readPage,
    });
    const after = await readPipelineRunHistoryPages({
      scope: afterReader.scope,
      workflowIds: corpus.workflowIds,
      readPage: afterReader.readPage,
    });
    const delta = comparePipelineWorkflowCoverageDelta({ before, after });
    const labels = corpus.labels.removed.map((workflowId) => ({
      workflowId: `${workflowId}.wrong`,
      change: 'lost' as const,
    }));
    const actual = delta.lostWorkflowIds.map((workflowId) => ({
      workflowId,
      change: 'lost' as const,
    }));

    expect(score(labels, actual)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
