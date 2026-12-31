import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  PIPELINE_ATTEMPT_JOB_COVERAGE_MAX_INVENTORIES,
  PIPELINE_ATTEMPT_JOB_COVERAGE_MAX_JOBS,
  PipelineAttemptJobCoverageError,
  projectPipelineAttemptJobCoverage,
  type PipelineAttemptJobCoverageProjection,
  type PipelineAttemptJobCoverageRequest,
  type PipelineAttemptJobCoverageStatus,
  type PipelineAttemptJobInventory,
  type PipelineJobRecord,
} from '../src/pipeline-attempt-job-coverage.js';
import type { PipelineRunHistoryRecord, PipelineRunScope } from '../src/pipeline-run-history.js';

interface CoverageLabel {
  readonly workflowId: string;
  readonly runId: number;
  readonly attempt: number;
  readonly jobId: string;
  readonly classification: 'matched' | 'absent' | 'unobserved' | 'unexpected';
}

interface CorpusCase {
  readonly id: string;
  readonly description: string;
  readonly request: PipelineAttemptJobCoverageRequest;
  readonly expectedStatus: PipelineAttemptJobCoverageStatus;
  readonly expectedLabels: readonly CoverageLabel[];
}

interface CorpusDocument {
  readonly schemaVersion: number;
  readonly corpusId: string;
  readonly note: string;
  readonly cases: readonly CorpusCase[];
}

const SCOPE: PipelineRunScope = {
  repositoryId: 42,
  headSha: 'a'.repeat(40),
};
const OTHER_HEAD = 'b'.repeat(40);

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/pipeline-attempt-job-coverage-v1/corpus.json',
    import.meta.url,
  ),
);

function makeRun(overrides: Partial<PipelineRunHistoryRecord> = {}): PipelineRunHistoryRecord {
  return {
    repositoryId: SCOPE.repositoryId,
    headSha: SCOPE.headSha,
    workflowId: '.github/workflows/ci.yml',
    runId: 1001,
    attempt: 1,
    status: 'completed',
    conclusion: 'success',
    ...overrides,
  };
}

function makeJob(overrides: Partial<PipelineJobRecord> = {}): PipelineJobRecord {
  return {
    repositoryId: SCOPE.repositoryId,
    headSha: SCOPE.headSha,
    workflowId: '.github/workflows/ci.yml',
    runId: 1001,
    attempt: 1,
    jobId: 'build',
    status: 'completed',
    conclusion: 'success',
    ...overrides,
  };
}

function makeInventory(
  overrides: Partial<PipelineAttemptJobInventory> = {},
): PipelineAttemptJobInventory {
  return {
    repositoryId: SCOPE.repositoryId,
    headSha: SCOPE.headSha,
    workflowId: '.github/workflows/ci.yml',
    runId: 1001,
    attempt: 1,
    complete: true,
    jobs: [],
    ...overrides,
  };
}

function extractLabels(projection: PipelineAttemptJobCoverageProjection): CoverageLabel[] {
  const labels: CoverageLabel[] = [];
  for (const workflow of projection.workflows) {
    for (const run of workflow.runs) {
      for (const job of run.matchedJobs) {
        labels.push({
          workflowId: run.workflowId,
          runId: run.runId,
          attempt: run.attempt,
          jobId: job.jobId,
          classification: 'matched',
        });
      }
      for (const jobId of run.absentJobs) {
        labels.push({
          workflowId: run.workflowId,
          runId: run.runId,
          attempt: run.attempt,
          jobId,
          classification: 'absent',
        });
      }
      for (const jobId of run.unobservedJobs) {
        labels.push({
          workflowId: run.workflowId,
          runId: run.runId,
          attempt: run.attempt,
          jobId,
          classification: 'unobserved',
        });
      }
      for (const job of run.unexpectedJobs) {
        labels.push({
          workflowId: run.workflowId,
          runId: run.runId,
          attempt: run.attempt,
          jobId: job.jobId,
          classification: 'unexpected',
        });
      }
    }
  }
  return labels;
}

function sameLabel(left: CoverageLabel, right: CoverageLabel): boolean {
  return (
    left.workflowId === right.workflowId &&
    left.runId === right.runId &&
    left.attempt === right.attempt &&
    left.jobId === right.jobId &&
    left.classification === right.classification
  );
}

function scoreLabels(actual: readonly CoverageLabel[], expected: readonly CoverageLabel[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => sameLabel(item, label));
    if (index >= 0) {
      truePositives += 1;
      remaining.splice(index, 1);
    }
  }
  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: actual.length ? truePositives / actual.length : expected.length === 0 ? 1 : null,
    recall: expected.length ? truePositives / expected.length : actual.length === 0 ? 1 : null,
  };
}

describe('projectPipelineAttemptJobCoverage', () => {
  it('never uses jobs from an older attempt to fill a gap in the latest attempt', () => {
    const result = projectPipelineAttemptJobCoverage({
      scope: SCOPE,
      workflowIds: ['.github/workflows/ci.yml'],
      runs: [
        makeRun({ attempt: 1, status: 'completed', conclusion: 'failure' }),
        makeRun({ attempt: 2, status: 'completed', conclusion: 'success' }),
      ],
      expectations: [
        {
          workflowId: '.github/workflows/ci.yml',
          runId: 1001,
          attempt: 2,
          rerunScope: 'full',
          jobIds: ['build', 'test'],
        },
      ],
      inventories: [
        makeInventory({
          attempt: 1,
          complete: true,
          jobs: [makeJob({ attempt: 1, jobId: 'build' }), makeJob({ attempt: 1, jobId: 'test' })],
        }),
        makeInventory({
          attempt: 2,
          complete: true,
          jobs: [makeJob({ attempt: 2, jobId: 'build' })],
        }),
      ],
    });

    expect(result.status).toBe('absent_jobs');
    expect(result.ignoredOlderAttemptInventoryCount).toBe(1);
    expect(result.ignoredOlderAttemptJobCount).toBe(2);
    const run = result.workflows[0]!.runs[0]!;
    expect(run.attempt).toBe(2);
    expect(run.matchedJobs.map((job) => job.jobId)).toEqual(['build']);
    expect(run.absentJobs).toEqual(['test']);
    expect(run.unobservedJobs).toEqual([]);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(run)).toBe(true);
  });

  it('separates absent jobs in a complete inventory from unobserved jobs in a partial one', () => {
    const result = projectPipelineAttemptJobCoverage({
      scope: SCOPE,
      workflowIds: ['.github/workflows/ci.yml'],
      runs: [makeRun({ runId: 1001 }), makeRun({ runId: 1002 })],
      expectations: [
        {
          workflowId: '.github/workflows/ci.yml',
          runId: 1001,
          attempt: 1,
          jobIds: ['build', 'test'],
        },
        {
          workflowId: '.github/workflows/ci.yml',
          runId: 1002,
          attempt: 1,
          jobIds: ['build', 'test'],
        },
      ],
      inventories: [
        makeInventory({
          runId: 1001,
          complete: true,
          jobs: [makeJob({ runId: 1001, jobId: 'build' })],
        }),
        makeInventory({
          runId: 1002,
          complete: false,
          jobs: [makeJob({ runId: 1002, jobId: 'build' })],
        }),
      ],
    });

    const completeRun = result.workflows[0]!.runs.find((run) => run.runId === 1001)!;
    const partialRun = result.workflows[0]!.runs.find((run) => run.runId === 1002)!;
    expect(completeRun.inventoryStatus).toBe('complete');
    expect(completeRun.status).toBe('absent_jobs');
    expect(completeRun.absentJobs).toEqual(['test']);
    expect(completeRun.unobservedJobs).toEqual([]);

    expect(partialRun.inventoryStatus).toBe('partial');
    expect(partialRun.status).toBe('incomplete');
    expect(partialRun.absentJobs).toEqual([]);
    expect(partialRun.unobservedJobs).toEqual(['test']);
  });

  it('marks runs missing expectations or inventories explicitly without inferring from YAML', () => {
    const result = projectPipelineAttemptJobCoverage({
      scope: SCOPE,
      workflowIds: ['.github/workflows/ci.yml'],
      runs: [makeRun({ runId: 1001 }), makeRun({ runId: 1002 })],
      expectations: [
        {
          workflowId: '.github/workflows/ci.yml',
          runId: 1002,
          attempt: 1,
          jobIds: ['build'],
        },
      ],
      inventories: [],
    });

    const missingExp = result.workflows[0]!.runs.find((run) => run.runId === 1001)!;
    const missingInv = result.workflows[0]!.runs.find((run) => run.runId === 1002)!;
    expect(missingExp.expectationPresent).toBe(false);
    expect(missingExp.status).toBe('missing_expectation');
    expect(missingInv.expectationPresent).toBe(true);
    expect(missingInv.inventoryStatus).toBe('missing');
    expect(missingInv.status).toBe('incomplete');
    expect(missingInv.unobservedJobs).toEqual(['build']);
  });

  it('deduplicates identical job replays and rejects contradictory duplicates', () => {
    const job = makeJob({ jobId: 'build' });
    const deduped = projectPipelineAttemptJobCoverage({
      scope: SCOPE,
      workflowIds: ['.github/workflows/ci.yml'],
      runs: [makeRun()],
      expectations: [
        {
          workflowId: '.github/workflows/ci.yml',
          runId: 1001,
          attempt: 1,
          jobIds: ['build'],
        },
      ],
      inventories: [makeInventory({ jobs: [job, { ...job }] })],
    });

    expect(deduped.status).toBe('covered');
    expect(deduped.deduplicatedJobCount).toBe(1);

    expect(() =>
      projectPipelineAttemptJobCoverage({
        scope: SCOPE,
        workflowIds: ['.github/workflows/ci.yml'],
        runs: [makeRun()],
        expectations: [],
        inventories: [
          makeInventory({
            jobs: [
              makeJob({ jobId: 'build', status: 'completed', conclusion: 'success' }),
              makeJob({ jobId: 'build', status: 'completed', conclusion: 'failure' }),
            ],
          }),
        ],
      }),
    ).toThrowError(new PipelineAttemptJobCoverageError('conflicting_duplicate'));
  });

  it('rejects cross-repository inventories and jobs, and mismatched job attempt scope', () => {
    expect(() =>
      projectPipelineAttemptJobCoverage({
        scope: SCOPE,
        workflowIds: ['.github/workflows/ci.yml'],
        runs: [makeRun()],
        expectations: [],
        inventories: [makeInventory({ repositoryId: SCOPE.repositoryId + 1 })],
      }),
    ).toThrowError(new PipelineAttemptJobCoverageError('invalid_scope'));

    expect(() =>
      projectPipelineAttemptJobCoverage({
        scope: SCOPE,
        workflowIds: ['.github/workflows/ci.yml'],
        runs: [makeRun()],
        expectations: [],
        inventories: [makeInventory({ jobs: [makeJob({ attempt: 2 })] })],
      }),
    ).toThrowError(new PipelineAttemptJobCoverageError('invalid_scope'));
  });

  it('ignores stale head inventories and jobs, unrelated workflows, and enforces bounds', () => {
    const result = projectPipelineAttemptJobCoverage({
      scope: SCOPE,
      workflowIds: ['.github/workflows/ci.yml'],
      runs: [makeRun()],
      expectations: [
        {
          workflowId: '.github/workflows/ci.yml',
          runId: 1001,
          attempt: 1,
          jobIds: ['build'],
        },
      ],
      inventories: [
        makeInventory({
          headSha: OTHER_HEAD,
          jobs: [makeJob({ headSha: OTHER_HEAD, jobId: 'build' })],
        }),
        makeInventory({
          workflowId: '.github/workflows/other.yml',
          runId: 9999,
          jobs: [makeJob({ workflowId: '.github/workflows/other.yml', runId: 9999 })],
        }),
        makeInventory({
          runId: 8888,
          jobs: [makeJob({ runId: 8888 })],
        }),
        makeInventory({
          jobs: [makeJob({ jobId: 'build' })],
        }),
      ],
    });

    expect(result.status).toBe('covered');
    expect(result.ignoredOtherHeadInventoryCount).toBe(1);
    expect(result.ignoredOtherHeadJobCount).toBe(1);
    expect(result.ignoredUnrelatedWorkflowInventoryCount).toBe(1);
    expect(result.ignoredUnmatchedRunInventoryCount).toBe(1);

    expect(() =>
      projectPipelineAttemptJobCoverage({
        scope: SCOPE,
        workflowIds: ['.github/workflows/ci.yml'],
        runs: [],
        expectations: [],
        inventories: Array.from(
          { length: PIPELINE_ATTEMPT_JOB_COVERAGE_MAX_INVENTORIES + 1 },
          (_, index) => makeInventory({ runId: index + 1 }),
        ),
      }),
    ).toThrowError(new PipelineAttemptJobCoverageError('size_limit'));

    expect(() =>
      projectPipelineAttemptJobCoverage({
        scope: SCOPE,
        workflowIds: ['.github/workflows/ci.yml'],
        runs: [makeRun()],
        expectations: [],
        inventories: [
          makeInventory({
            jobs: Array.from({ length: PIPELINE_ATTEMPT_JOB_COVERAGE_MAX_JOBS + 1 }, (_, index) =>
              makeJob({ jobId: `job-${index}` }),
            ),
          }),
        ],
      }),
    ).toThrowError(new PipelineAttemptJobCoverageError('size_limit'));
  });
});

describe('pipeline-attempt-job-coverage-v1 corpus', () => {
  it('replays every synthetic case and scores exact workflow, run, attempt, and job labels', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as CorpusDocument;
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.corpusId).toBe('pipeline-attempt-job-coverage-v1');
    expect(new Set(corpus.cases.map((item) => item.id)).size).toBe(corpus.cases.length);

    const allActual: CoverageLabel[] = [];
    const allExpected: CoverageLabel[] = [];
    for (const item of corpus.cases) {
      const projection = projectPipelineAttemptJobCoverage(item.request);
      expect(projection.status, `${item.id}: status`).toBe(item.expectedStatus);
      const actual = extractLabels(projection);
      const caseScore = scoreLabels(actual, item.expectedLabels);
      expect(caseScore.extras, `${item.id}: extras`).toBe(0);
      expect(caseScore.misses, `${item.id}: misses`).toBe(0);
      allActual.push(...actual);
      allExpected.push(...item.expectedLabels);
    }

    const totals = scoreLabels(allActual, allExpected);
    expect(totals).toEqual({
      truePositives: 18,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('fails exact scoring when a workflow, run, attempt, job, or classification label drifts', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as CorpusDocument;
    const sample = corpus.cases.find((item) => item.id === 'clean-scoped-rerun')!;
    const actual = extractLabels(projectPipelineAttemptJobCoverage(sample.request));
    expect(actual).toHaveLength(1);
    const drifted: CoverageLabel = {
      ...sample.expectedLabels[0]!,
      attempt: 1,
    };
    expect(scoreLabels(actual, [drifted])).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
