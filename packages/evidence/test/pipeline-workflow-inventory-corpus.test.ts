import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  projectPipelineRunHistory,
  type PipelineRunConclusion,
  type PipelineRunHistoryRecord,
  type PipelineRunHistoryStatus,
  type PipelineRunScope,
  type PipelineRunStatus,
  type PipelineWorkflowHistory,
} from '../src/pipeline-run-history.js';

interface AttemptLabel {
  attempt: number;
  status: PipelineRunStatus;
  conclusion: PipelineRunConclusion | null;
}

interface RunLabel {
  workflowId: string;
  runId: number;
  state: 'pending' | 'completed';
  conclusion: PipelineRunConclusion | null;
  latestAttempt: AttemptLabel;
  attempts: AttemptLabel[];
}

interface WorkflowLabel {
  workflowId: string;
  status: PipelineRunHistoryStatus;
  runs: RunLabel[];
}

interface FixtureRecord extends Omit<PipelineRunHistoryRecord, keyof PipelineRunScope> {
  headSha?: string;
}

interface UnavailableEntry {
  workflowId?: string;
  runId?: number;
  reason: string;
}

interface InventoryCase {
  id: string;
  workflowIds: string[];
  truncated: boolean;
  expectedStatus: PipelineRunHistoryStatus;
  expectedCounts: {
    deduplicated: number;
    otherHead: number;
    unrelatedWorkflow: number;
  };
  expectedWorkflows: WorkflowLabel[];
  unavailable: UnavailableEntry[];
}

interface Corpus {
  version: number;
  scope: PipelineRunScope;
  observedRecords: FixtureRecord[];
  cases: InventoryCase[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/pipeline-workflow-inventory-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;

function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) =>
      left.localeCompare(right),
    );
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function same(left: unknown, right: unknown): boolean {
  return canonical(left) === canonical(right);
}

function score(actual: readonly WorkflowLabel[], expected: readonly WorkflowLabel[]) {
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

function observedRecords(): PipelineRunHistoryRecord[] {
  return corpus.observedRecords.map((record) => ({ ...corpus.scope, ...record }));
}

function workflowLabels(workflows: readonly PipelineWorkflowHistory[]): WorkflowLabel[] {
  return workflows.map((workflow) => ({
    workflowId: workflow.workflowId,
    status: workflow.status,
    runs: workflow.runs.map((run) => ({
      workflowId: run.workflowId,
      runId: run.runId,
      state: run.state,
      conclusion: run.conclusion,
      latestAttempt: {
        attempt: run.latestAttempt.attempt,
        status: run.latestAttempt.status,
        conclusion: run.latestAttempt.conclusion,
      },
      attempts: run.attempts.map((attempt) => ({
        attempt: attempt.attempt,
        status: attempt.status,
        conclusion: attempt.conclusion,
      })),
    })),
  }));
}

describe('pipeline workflow inventory corpus v1', () => {
  it('scores fixed observed runs against independently labeled expanding workflow inventories', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'complete-subset',
      'with-unobserved-workflow',
      'with-pending-and-other-head',
      'truncated-with-pending-and-other-head',
      'pending-without-missing',
      'only-missing-workflows',
    ]);

    const records = observedRecords();
    const allObserved: WorkflowLabel[] = [];
    const allExpected: WorkflowLabel[] = [];
    const unavailableByCase: { caseId: string; unavailable: UnavailableEntry[] }[] = [];

    for (const item of corpus.cases) {
      const projection = projectPipelineRunHistory({
        scope: corpus.scope,
        workflowIds: item.workflowIds,
        records,
        truncated: item.truncated,
      });

      expect(projection.status, item.id).toBe(item.expectedStatus);
      expect(projection.truncated, item.id).toBe(item.truncated);
      expect(projection.deduplicatedCount, item.id).toBe(item.expectedCounts.deduplicated);
      expect(projection.ignoredOtherHeadCount, item.id).toBe(item.expectedCounts.otherHead);
      expect(projection.ignoredUnrelatedWorkflowCount, item.id).toBe(
        item.expectedCounts.unrelatedWorkflow,
      );

      const actual = workflowLabels(projection.workflows);
      const metrics = score(actual, item.expectedWorkflows);
      expect(metrics, item.id).toMatchObject({ extras: 0, misses: 0 });
      expect(metrics.precision, item.id).toBe(1);
      expect(metrics.recall, item.id).toBe(1);

      allObserved.push(...actual);
      allExpected.push(...item.expectedWorkflows);
      if (item.unavailable.length > 0) {
        unavailableByCase.push({ caseId: item.id, unavailable: item.unavailable });
      }
      console.info(`${item.id}: ${JSON.stringify(metrics)} unavailable=${item.unavailable.length}`);
    }

    const totals = score(allObserved, allExpected);
    expect(totals).toMatchObject({ truePositives: 20, extras: 0, misses: 0 });
    expect(totals.precision).toBe(1);
    expect(totals.recall).toBe(1);

    const unavailableCount = unavailableByCase.reduce(
      (sum, entry) => sum + entry.unavailable.length,
      0,
    );
    expect(unavailableCount).toBe(11);
    console.info(
      `overall: ${JSON.stringify(totals)} unavailableEntries=${unavailableCount} unavailableCases=${unavailableByCase.length}`,
    );
  });

  it('preserves completed-vs-success distinction, ignored counters, and retained attempt identities', () => {
    const records = observedRecords();

    const subset = projectPipelineRunHistory({
      scope: corpus.scope,
      workflowIds: ['.github/workflows/build.yml', '.github/workflows/lint.yml'],
      records,
    });
    expect(subset.ignoredUnrelatedWorkflowCount).toBe(3);
    expect(subset.ignoredOtherHeadCount).toBe(1);
    expect(subset.deduplicatedCount).toBe(1);

    const buildRun = subset.workflows.find(
      (workflow) => workflow.workflowId === '.github/workflows/build.yml',
    )!.runs[0]!;
    expect(buildRun.state).toBe('completed');
    expect(buildRun.conclusion).toBe('failure');
    expect(buildRun.attempts).toEqual([
      { attempt: 1, status: 'completed', conclusion: 'success' },
      { attempt: 2, status: 'completed', conclusion: 'failure' },
    ]);

    const expanded = projectPipelineRunHistory({
      scope: corpus.scope,
      workflowIds: [
        '.github/workflows/build.yml',
        '.github/workflows/deploy.yml',
        '.github/workflows/lint.yml',
        '.github/workflows/release.yml',
        '.github/workflows/security.yml',
      ],
      records,
    });
    expect(expanded.ignoredUnrelatedWorkflowCount).toBe(1);
    expect(expanded.ignoredOtherHeadCount).toBe(1);
    expect(expanded.deduplicatedCount).toBe(1);

    const securityRun = expanded.workflows.find(
      (workflow) => workflow.workflowId === '.github/workflows/security.yml',
    )!.runs[0]!;
    expect(securityRun.state).toBe('pending');
    expect(securityRun.conclusion).toBeNull();
    expect(securityRun.attempts).toEqual([
      { attempt: 1, status: 'completed', conclusion: 'success' },
      { attempt: 2, status: 'in_progress', conclusion: null },
    ]);
  });

  it('is order independent and detects a corrupted label as one miss and one extra', () => {
    const item = corpus.cases[2]!;
    const records = observedRecords();

    const forward = projectPipelineRunHistory({
      scope: corpus.scope,
      workflowIds: item.workflowIds,
      records,
      truncated: item.truncated,
    });
    const reverse = projectPipelineRunHistory({
      scope: corpus.scope,
      workflowIds: [...item.workflowIds].reverse(),
      records: [...records].reverse(),
      truncated: item.truncated,
    });
    expect(reverse).toEqual(forward);

    const actual = workflowLabels(forward.workflows);
    const corrupted = item.expectedWorkflows.map((workflow) => {
      if (workflow.workflowId !== '.github/workflows/build.yml') return workflow;
      return {
        ...workflow,
        runs: workflow.runs.map((run) => ({
          ...run,
          conclusion: 'success' as const,
          latestAttempt: { ...run.latestAttempt, conclusion: 'success' as const },
        })),
      };
    });
    expect(score(actual, corrupted)).toMatchObject({
      truePositives: item.expectedWorkflows.length - 1,
      extras: 1,
      misses: 1,
    });
  });

  it('prevents duplicate observations from matching a single expected label twice', () => {
    const item = corpus.cases[0]!;
    const expected = item.expectedWorkflows;
    const duplicated = [...expected, expected[0]!];
    expect(score(duplicated, expected)).toMatchObject({
      truePositives: expected.length,
      extras: 1,
      misses: 0,
    });
  });
});
