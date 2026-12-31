import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type {
  PipelineRunConclusion,
  PipelineRunHistoryRecord,
  PipelineRunHistoryStatus,
} from '../src/pipeline-run-history.js';
import {
  projectPipelineWorkflowOutcomeDelta,
  type PipelineWorkflowDeltaOutcome,
  type PipelineWorkflowOutcomeDeltaProjection,
} from '../src/pipeline-workflow-outcome-delta.js';

interface FailureLabel {
  workflowId: string;
  runId: number;
  attempt: number;
  conclusion: PipelineRunConclusion;
}

interface InventoryEntry {
  workflowId: string;
  baselineStatus: PipelineRunHistoryStatus;
  currentStatus: PipelineRunHistoryStatus;
  outcome: PipelineWorkflowDeltaOutcome;
  newlyObservedFailure: boolean;
}

interface FixtureRecord {
  workflowId: string;
  runId: number;
  attempt: number;
  status: PipelineRunHistoryRecord['status'];
  conclusion: PipelineRunConclusion | null;
}

interface FixtureSide {
  headSha: string;
  truncated: boolean;
  records: FixtureRecord[];
}

interface FixtureCurrent extends FixtureSide {
  expectedBaselineStatus: PipelineRunHistoryStatus;
  expectedCurrentStatus: PipelineRunHistoryStatus;
  expectedInventory: InventoryEntry[];
  expectedNewlyFailing: FailureLabel[];
  retryAttributionCounterexample?: FailureLabel;
}

interface FixtureCase {
  id: string;
  workflowIds: string[];
  baseline: FixtureSide;
  defect: FixtureCurrent;
  corrected: FixtureCurrent;
}

interface Corpus {
  version: number;
  repositoryId: number;
  cases: FixtureCase[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/workflow-outcome-replay-v1/corpus.json', import.meta.url),
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;

function sameLabel(left: FailureLabel, right: FailureLabel): boolean {
  return (
    left.workflowId === right.workflowId &&
    left.runId === right.runId &&
    left.attempt === right.attempt &&
    left.conclusion === right.conclusion
  );
}

function score(actual: readonly FailureLabel[], expected: readonly FailureLabel[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => sameLabel(observation, label));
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

function toRecords(repositoryId: number, side: FixtureSide): PipelineRunHistoryRecord[] {
  return side.records.map((record) => ({
    repositoryId,
    headSha: side.headSha,
    ...record,
  }));
}

function inventoryOf(projection: PipelineWorkflowOutcomeDeltaProjection): InventoryEntry[] {
  return projection.workflows.map((workflow) => ({
    workflowId: workflow.workflowId,
    baselineStatus: workflow.baseline.status,
    currentStatus: workflow.current.status,
    outcome: workflow.outcome,
    newlyObservedFailure: workflow.newlyObservedFailure,
  }));
}

function newlyFailingLabelsOf(projection: PipelineWorkflowOutcomeDeltaProjection): FailureLabel[] {
  return projection.newlyFailingWorkflows.flatMap((workflow) =>
    workflow.contributingFailures.map((failure) => ({
      workflowId: failure.workflowId,
      runId: failure.runId,
      attempt: failure.attempt,
      conclusion: failure.conclusion!,
    })),
  );
}

function runDelta(item: FixtureCase, current: FixtureCurrent, options: { reverse?: boolean } = {}) {
  const workflowIds = options.reverse ? [...item.workflowIds].reverse() : item.workflowIds;
  const baselineRecords = toRecords(corpus.repositoryId, item.baseline);
  const currentRecords = toRecords(corpus.repositoryId, current);
  return projectPipelineWorkflowOutcomeDelta({
    workflowIds,
    baseline: {
      scope: { repositoryId: corpus.repositoryId, headSha: item.baseline.headSha },
      truncated: item.baseline.truncated,
      records: options.reverse ? [...baselineRecords].reverse() : baselineRecords,
    },
    current: {
      scope: { repositoryId: corpus.repositoryId, headSha: current.headSha },
      truncated: current.truncated,
      records: options.reverse ? [...currentRecords].reverse() : currentRecords,
    },
  });
}

describe('workflow outcome replay corpus v1', () => {
  it('asserts the complete workflow status inventory and scores newly failing labels across defect and corrected heads', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'mixed-outcome-pair',
      'incomplete-current-pair',
      'incomplete-baseline-pair',
    ]);

    const allObserved: FailureLabel[] = [];
    const allExpected: FailureLabel[] = [];

    for (const item of corpus.cases) {
      for (const [label, current] of [
        ['defect', item.defect],
        ['corrected', item.corrected],
      ] as const) {
        const projection = runDelta(item, current);
        expect(projection.repositoryId, `${item.id}/${label}`).toBe(corpus.repositoryId);
        expect(projection.baselineStatus, `${item.id}/${label}`).toBe(
          current.expectedBaselineStatus,
        );
        expect(projection.currentStatus, `${item.id}/${label}`).toBe(current.expectedCurrentStatus);
        expect(inventoryOf(projection), `${item.id}/${label}`).toEqual(current.expectedInventory);

        const actualLabels = newlyFailingLabelsOf(projection);
        const metrics = score(actualLabels, current.expectedNewlyFailing);
        expect(metrics, `${item.id}/${label}`).toMatchObject({ extras: 0, misses: 0 });

        allObserved.push(...actualLabels);
        allExpected.push(...current.expectedNewlyFailing);
      }
    }

    const totals = score(allObserved, allExpected);
    expect(totals).toEqual({
      truePositives: 2,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('loses a match when a failure is attributed to the successful retry even with equal totals', () => {
    const mixed = corpus.cases.find(({ id }) => id === 'mixed-outcome-pair')!;
    const projection = runDelta(mixed, mixed.defect);
    const actualLabels = newlyFailingLabelsOf(projection);
    const counterexample = mixed.defect.retryAttributionCounterexample!;

    expect(actualLabels).toEqual([
      {
        workflowId: '.github/workflows/ci.yml',
        runId: 201,
        attempt: 1,
        conclusion: 'failure',
      },
    ]);

    const misattributed = [counterexample];
    expect(misattributed.length).toBe(mixed.defect.expectedNewlyFailing.length);
    expect(score(misattributed, mixed.defect.expectedNewlyFailing)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });

  it('keeps observed failures visible on truncated current heads and withholds them on truncated baselines', () => {
    const currentTruncated = corpus.cases.find(({ id }) => id === 'incomplete-current-pair')!;
    const currentDefect = runDelta(currentTruncated, currentTruncated.defect);
    expect(currentDefect.currentTruncated).toBe(true);
    expect(currentDefect.newlyFailingWorkflows).toHaveLength(1);
    expect(currentDefect.newlyFailingWorkflows[0]!.currentTruncated).toBe(true);
    expect(
      currentDefect.workflows.find((w) => w.workflowId === '.github/workflows/deploy.yml')?.outcome,
    ).toBe('incomplete');

    const baselineTruncated = corpus.cases.find(({ id }) => id === 'incomplete-baseline-pair')!;
    const baselineDefect = runDelta(baselineTruncated, baselineTruncated.defect);
    expect(baselineDefect.baselineTruncated).toBe(true);
    expect(baselineDefect.baselineStatus).toBe('incomplete');
    expect(baselineDefect.newlyFailingWorkflows).toEqual([]);
  });

  it('produces identical projections when workflow and record input orders are reversed', () => {
    for (const item of corpus.cases) {
      expect(runDelta(item, item.defect, { reverse: true }), `${item.id}/defect`).toEqual(
        runDelta(item, item.defect),
      );
      expect(runDelta(item, item.corrected, { reverse: true }), `${item.id}/corrected`).toEqual(
        runDelta(item, item.corrected),
      );
    }
  });
});
