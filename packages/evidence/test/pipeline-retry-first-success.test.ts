import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { assessPipelineAttemptCoverage } from '../src/pipeline-attempt-coverage.js';
import { assessPipelineRetryFirstSuccess } from '../src/pipeline-retry-first-success.js';
import {
  projectPipelineRunHistory,
  type PipelineRunHistoryRecord,
  type PipelineRunScope,
} from '../src/pipeline-run-history.js';

interface Label {
  workflowId: string;
  runId: number;
  firstSuccessAttempt: number | null;
  firstSuccessStatus: 'proven' | 'uncertain' | 'no_success' | 'pending';
}
interface Case {
  id: string;
  truncated: boolean;
  records: Omit<PipelineRunHistoryRecord, keyof PipelineRunScope>[];
  expected: Label[];
  uncertainRunCount: number;
}
interface Corpus {
  scope: PipelineRunScope;
  workflowIds: string[];
  cases: Case[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/pipeline-retry-first-success-v1/corpus.json',
    import.meta.url,
  ),
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;

function score(actual: readonly Label[], expected: readonly Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const label of actual) {
    const index = remaining.findIndex(
      (candidate) => JSON.stringify(candidate) === JSON.stringify(label),
    );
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

describe('pipeline retry first success', () => {
  it('scores independently labeled seeded and clean cases and keeps uncertainty separate', () => {
    const allActual: Label[] = [];
    const allExpected: Label[] = [];
    for (const item of corpus.cases) {
      const history = projectPipelineRunHistory({
        scope: corpus.scope,
        workflowIds: corpus.workflowIds,
        records: item.records.map((record) => ({ ...corpus.scope, ...record })),
        truncated: item.truncated,
      });
      const result = assessPipelineRetryFirstSuccess(
        history,
        assessPipelineAttemptCoverage(history),
      );
      const actual = result.workflows.flatMap((workflow) =>
        workflow.runs.map(({ workflowId, runId, firstSuccessAttempt, firstSuccessStatus }) => ({
          workflowId,
          runId,
          firstSuccessAttempt,
          firstSuccessStatus,
        })),
      );
      const metrics = score(actual, item.expected);
      expect(metrics, item.id).toMatchObject({ extras: 0, misses: 0 });
      expect(result.uncertainRunCount, item.id).toBe(item.uncertainRunCount);
      if (item.id === 'seeded-gaps-and-reruns') {
        expect(result.workflows[1]!.runs[1]).toMatchObject({
          firstSuccessAttempt: 1,
          firstSuccessStatus: 'proven',
          state: 'pending',
        });
      }
      allActual.push(...actual);
      allExpected.push(...item.expected);
    }
    expect(score(allActual, allExpected)).toMatchObject({
      truePositives: 6,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('keeps latest failure, handles huge intervals compactly, and rejects mismatched projections', () => {
    const max = Number.MAX_SAFE_INTEGER;
    const records: PipelineRunHistoryRecord[] = [
      {
        ...corpus.scope,
        workflowId: corpus.workflowIds[0]!,
        runId: 3301,
        attempt: 1,
        status: 'completed',
        conclusion: 'success',
      },
      {
        ...corpus.scope,
        workflowId: corpus.workflowIds[0]!,
        runId: 3301,
        attempt: 3,
        status: 'completed',
        conclusion: 'failure',
      },
      {
        ...corpus.scope,
        workflowId: corpus.workflowIds[1]!,
        runId: 3302,
        attempt: max,
        status: 'completed',
        conclusion: 'failure',
      },
    ];
    const history = projectPipelineRunHistory({
      scope: corpus.scope,
      workflowIds: corpus.workflowIds,
      records,
    });
    const report = assessPipelineRetryFirstSuccess(history, assessPipelineAttemptCoverage(history));
    const first = report.workflows[0]!.runs[0]!;
    expect(first).toMatchObject({
      firstSuccessAttempt: 1,
      firstSuccessStatus: 'proven',
      conclusion: 'failure',
      latestAttempt: { attempt: 3, conclusion: 'failure' },
    });
    expect(report.workflows[0]!.runs[0]!.missingIntervals).toEqual([{ start: 2, end: 2 }]);
    expect(report.workflows[1]!.runs[0]!.missingIntervals).toEqual([{ start: 1, end: max - 1 }]);
    expect(() =>
      assessPipelineRetryFirstSuccess(
        history,
        assessPipelineAttemptCoverage(
          projectPipelineRunHistory({
            scope: corpus.scope,
            workflowIds: [corpus.workflowIds[0]!],
            records: records.slice(0, 2),
          }),
        ),
      ),
    ).toThrow();
  });
});
