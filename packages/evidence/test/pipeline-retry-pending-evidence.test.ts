import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PIPELINE_RUN_HISTORY_MAX_RECORDS,
  PIPELINE_RUN_HISTORY_MAX_WORKFLOWS,
  PipelineRunHistoryError,
  type PipelineRunHistoryRecord,
  type PipelineRunHistoryRequest,
  type PipelineRunScope,
} from '../src/pipeline-run-history.js';
import {
  classifyPendingPipelineRetries,
  type PipelinePendingRetryCounts,
  type PipelinePendingRunEvidence,
} from '../src/pipeline-retry-pending-evidence.js';

const SCOPE: PipelineRunScope = {
  repositoryId: 42,
  headSha: 'a'.repeat(40),
};

const CI_WORKFLOW = '.github/workflows/ci.yml';
const CORPUS_PATH = resolve(
  import.meta.dirname,
  '../../../fixtures/evaluation/pipeline-retry-pending-evidence-v1.json',
);

interface CorpusProjectionCase {
  readonly id: string;
  readonly kind: 'projection';
  readonly request: PipelineRunHistoryRequest;
  readonly expected: {
    readonly status: string;
    readonly truncated: boolean;
    readonly incompleteHistory: boolean;
    readonly deduplicatedCount: number;
    readonly ignoredOtherHeadCount: number;
    readonly ignoredUnrelatedWorkflowCount: number;
    readonly counts: PipelinePendingRetryCounts;
    readonly pendingRuns: readonly PipelinePendingRunEvidence[];
  };
}

interface CorpusErrorCase {
  readonly id: string;
  readonly kind: 'error';
  readonly request: PipelineRunHistoryRequest;
  readonly expectedError: string;
}

interface CorpusFile {
  readonly version: number;
  readonly cases: readonly (CorpusProjectionCase | CorpusErrorCase)[];
}

function makeRecord(overrides: Partial<PipelineRunHistoryRecord> = {}): PipelineRunHistoryRecord {
  return {
    repositoryId: SCOPE.repositoryId,
    headSha: SCOPE.headSha,
    workflowId: CI_WORKFLOW,
    runId: 9001,
    attempt: 1,
    status: 'completed',
    conclusion: 'failure',
    ...overrides,
  };
}

function loadCorpus(): CorpusFile {
  return JSON.parse(readFileSync(CORPUS_PATH, 'utf8')) as CorpusFile;
}

describe('classifyPendingPipelineRetries', () => {
  const corpus = loadCorpus();

  it('replays the labeled evaluation corpus with exact attribution, ordering, and counts', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.length).toBeGreaterThanOrEqual(8);

    for (const testCase of corpus.cases) {
      if (testCase.kind === 'error') {
        expect(() => classifyPendingPipelineRetries(testCase.request), testCase.id).toThrowError(
          PipelineRunHistoryError,
        );
        try {
          classifyPendingPipelineRetries(testCase.request);
        } catch (error) {
          expect(error, testCase.id).toBeInstanceOf(PipelineRunHistoryError);
          expect((error as PipelineRunHistoryError).reason, testCase.id).toBe(
            testCase.expectedError,
          );
        }
        continue;
      }

      const report = classifyPendingPipelineRetries(testCase.request);

      expect(report.status, testCase.id).toBe(testCase.expected.status);
      expect(report.truncated, testCase.id).toBe(testCase.expected.truncated);
      expect(report.incompleteHistory, testCase.id).toBe(testCase.expected.incompleteHistory);
      expect(report.deduplicatedCount, testCase.id).toBe(testCase.expected.deduplicatedCount);
      expect(report.ignoredOtherHeadCount, testCase.id).toBe(
        testCase.expected.ignoredOtherHeadCount,
      );
      expect(report.ignoredUnrelatedWorkflowCount, testCase.id).toBe(
        testCase.expected.ignoredUnrelatedWorkflowCount,
      );
      expect(report.counts, testCase.id).toEqual(testCase.expected.counts);
      expect(report.pendingRuns, testCase.id).toEqual(testCase.expected.pendingRuns);

      // Verify exact sum invariant across all classification buckets.
      const bucketSum =
        report.counts.pendingAfterFailure +
        report.counts.pendingAfterSuccess +
        report.counts.pendingAfterOtherConclusion +
        report.counts.pendingWithoutPredecessor +
        report.counts.pendingWithMissingPredecessor +
        report.counts.pendingWithNonCompletedPredecessor;
      expect(bucketSum, testCase.id).toBe(report.counts.totalPendingRuns);
      expect(report.pendingRuns.length, testCase.id).toBe(report.counts.totalPendingRuns);

      // Verify deterministic workflowId then runId ordering.
      const flattenedFromWorkflows = report.workflows.flatMap((workflow) => workflow.pendingRuns);
      expect(flattenedFromWorkflows, testCase.id).toEqual(report.pendingRuns);

      // Verify immutability of returned structures.
      expect(Object.isFrozen(report), testCase.id).toBe(true);
      expect(Object.isFrozen(report.scope), testCase.id).toBe(true);
      expect(Object.isFrozen(report.counts), testCase.id).toBe(true);
      expect(Object.isFrozen(report.workflows), testCase.id).toBe(true);
      expect(Object.isFrozen(report.pendingRuns), testCase.id).toBe(true);
      for (const pending of report.pendingRuns) {
        expect(Object.isFrozen(pending), testCase.id).toBe(true);
        expect(Object.isFrozen(pending.latestAttempt), testCase.id).toBe(true);
        if (pending.previousCompletedAttempt !== null) {
          expect(Object.isFrozen(pending.previousCompletedAttempt), testCase.id).toBe(true);
        }
      }
    }
  });

  it('rejects records from another repository via projectPipelineRunHistory scope checks', () => {
    expect(() =>
      classifyPendingPipelineRetries({
        scope: SCOPE,
        workflowIds: [CI_WORKFLOW],
        records: [makeRecord({ repositoryId: 99 })],
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_scope'));
  });

  it('enforces record count and workflow count limits from projectPipelineRunHistory', () => {
    const tooManyRecords = Array.from({ length: PIPELINE_RUN_HISTORY_MAX_RECORDS + 1 }, (_, i) =>
      makeRecord({ runId: 10000 + i }),
    );
    expect(() =>
      classifyPendingPipelineRetries({
        scope: SCOPE,
        workflowIds: [CI_WORKFLOW],
        records: tooManyRecords,
      }),
    ).toThrowError(new PipelineRunHistoryError('size_limit'));

    const tooManyWorkflows = Array.from(
      { length: PIPELINE_RUN_HISTORY_MAX_WORKFLOWS + 1 },
      (_, i) => `.github/workflows/wf-${i}.yml`,
    );
    expect(() =>
      classifyPendingPipelineRetries({
        scope: SCOPE,
        workflowIds: tooManyWorkflows,
        records: [],
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_input'));
  });

  it('returns empty pending runs when all observed runs are completed', () => {
    const report = classifyPendingPipelineRetries({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        makeRecord({ runId: 9001, attempt: 1, status: 'completed', conclusion: 'failure' }),
        makeRecord({ runId: 9001, attempt: 2, status: 'completed', conclusion: 'success' }),
      ],
    });

    expect(report.status).toBe('completed');
    expect(report.incompleteHistory).toBe(false);
    expect(report.pendingRuns).toEqual([]);
    expect(report.counts).toEqual({
      totalPendingRuns: 0,
      pendingAfterFailure: 0,
      pendingAfterSuccess: 0,
      pendingAfterOtherConclusion: 0,
      pendingWithoutPredecessor: 0,
      pendingWithMissingPredecessor: 0,
      pendingWithNonCompletedPredecessor: 0,
    });
  });

  it('marks history incomplete when an expected workflow has no runs', () => {
    const report = classifyPendingPipelineRetries({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW, '.github/workflows/deploy.yml'],
      records: [
        makeRecord({ runId: 9002, attempt: 1, status: 'completed', conclusion: 'success' }),
        makeRecord({ runId: 9002, attempt: 2, status: 'in_progress', conclusion: null }),
      ],
    });

    expect(report.status).toBe('incomplete');
    expect(report.truncated).toBe(false);
    expect(report.incompleteHistory).toBe(true);
    expect(report.counts.pendingAfterSuccess).toBe(1);
    expect(report.pendingRuns[0]?.state).toBe('pending');
    expect(report.pendingRuns[0]?.historyIncomplete).toBe(true);
  });

  it('preserves exact non-failure/non-success conclusions for remaining GitHub values', () => {
    const conclusions = ['skipped', 'neutral', 'stale', 'startup_failure'] as const;
    const records: PipelineRunHistoryRecord[] = [];
    conclusions.forEach((conclusion, idx) => {
      const runId = 9100 + idx;
      records.push(makeRecord({ runId, attempt: 1, status: 'completed', conclusion }));
      records.push(makeRecord({ runId, attempt: 2, status: 'queued', conclusion: null }));
    });

    const report = classifyPendingPipelineRetries({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records,
    });

    expect(report.counts.pendingAfterOtherConclusion).toBe(conclusions.length);
    expect(report.pendingRuns.map((entry) => entry.previousConclusion)).toEqual([...conclusions]);
  });

  it('is not exported from the @ctr/evidence package entry point', async () => {
    const pkgEntry = (await import('../src/index.js')) as Record<string, unknown>;
    expect('classifyPendingPipelineRetries' in pkgEntry).toBe(false);
  });
});
