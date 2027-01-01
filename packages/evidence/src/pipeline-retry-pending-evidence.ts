import {
  projectPipelineRunHistory,
  type PipelineRunAttempt,
  type PipelineRunConclusion,
  type PipelineRunHistoryProjection,
  type PipelineRunHistoryRequest,
  type PipelineRunHistoryStatus,
  type PipelineRunProjection,
  type PipelineRunScope,
  type PipelineWorkflowHistory,
} from './pipeline-run-history.js';

export type PipelinePendingRetryClassification =
  | 'pending_after_failure'
  | 'pending_after_success'
  | 'pending_after_other_conclusion'
  | 'pending_without_predecessor'
  | 'pending_with_missing_predecessor'
  | 'pending_with_non_completed_predecessor';

export interface PipelinePendingRunEvidence {
  readonly workflowId: string;
  readonly runId: number;
  readonly state: 'pending';
  readonly latestAttempt: PipelineRunAttempt;
  readonly classification: PipelinePendingRetryClassification;
  readonly previousCompletedAttempt: PipelineRunAttempt | null;
  readonly previousConclusion: PipelineRunConclusion | null;
  readonly hasGapBeforeLatest: boolean;
  readonly hasEarlierAttemptGap: boolean;
  readonly historyIncomplete: boolean;
}

export interface PipelinePendingRetryCounts {
  readonly totalPendingRuns: number;
  readonly pendingAfterFailure: number;
  readonly pendingAfterSuccess: number;
  readonly pendingAfterOtherConclusion: number;
  readonly pendingWithoutPredecessor: number;
  readonly pendingWithMissingPredecessor: number;
  readonly pendingWithNonCompletedPredecessor: number;
}

export interface PipelineWorkflowPendingRetryReport {
  readonly workflowId: string;
  readonly status: PipelineRunHistoryStatus;
  readonly pendingRuns: readonly PipelinePendingRunEvidence[];
}

export interface PipelinePendingRetryReport {
  readonly status: PipelineRunHistoryStatus;
  readonly scope: PipelineRunScope;
  readonly truncated: boolean;
  readonly incompleteHistory: boolean;
  readonly deduplicatedCount: number;
  readonly ignoredOtherHeadCount: number;
  readonly ignoredUnrelatedWorkflowCount: number;
  readonly counts: PipelinePendingRetryCounts;
  readonly workflows: readonly PipelineWorkflowPendingRetryReport[];
  readonly pendingRuns: readonly PipelinePendingRunEvidence[];
}

interface MutableCounts {
  totalPendingRuns: number;
  pendingAfterFailure: number;
  pendingAfterSuccess: number;
  pendingAfterOtherConclusion: number;
  pendingWithoutPredecessor: number;
  pendingWithMissingPredecessor: number;
  pendingWithNonCompletedPredecessor: number;
}

function createMutableCounts(): MutableCounts {
  return {
    totalPendingRuns: 0,
    pendingAfterFailure: 0,
    pendingAfterSuccess: 0,
    pendingAfterOtherConclusion: 0,
    pendingWithoutPredecessor: 0,
    pendingWithMissingPredecessor: 0,
    pendingWithNonCompletedPredecessor: 0,
  };
}

function incrementCount(
  counts: MutableCounts,
  classification: PipelinePendingRetryClassification,
): void {
  counts.totalPendingRuns += 1;
  switch (classification) {
    case 'pending_after_failure':
      counts.pendingAfterFailure += 1;
      break;
    case 'pending_after_success':
      counts.pendingAfterSuccess += 1;
      break;
    case 'pending_after_other_conclusion':
      counts.pendingAfterOtherConclusion += 1;
      break;
    case 'pending_without_predecessor':
      counts.pendingWithoutPredecessor += 1;
      break;
    case 'pending_with_missing_predecessor':
      counts.pendingWithMissingPredecessor += 1;
      break;
    case 'pending_with_non_completed_predecessor':
      counts.pendingWithNonCompletedPredecessor += 1;
      break;
  }
}

function hasAnyEarlierAttemptGap(attempts: readonly PipelineRunAttempt[], latest: number): boolean {
  let expected = 1;
  for (const entry of attempts) {
    if (entry.attempt >= latest) {
      break;
    }
    if (entry.attempt > expected) {
      return true;
    }
    expected = entry.attempt + 1;
  }
  return expected < latest;
}

function classifyCompletedConclusion(
  conclusion: PipelineRunConclusion,
): PipelinePendingRetryClassification {
  if (conclusion === 'failure') {
    return 'pending_after_failure';
  }
  if (conclusion === 'success') {
    return 'pending_after_success';
  }
  return 'pending_after_other_conclusion';
}

function classifyPendingRun(
  run: PipelineRunProjection,
  projection: PipelineRunHistoryProjection,
  workflow: PipelineWorkflowHistory,
): PipelinePendingRunEvidence {
  const latestOrdinal = run.latestAttempt.attempt;
  const latestAttempt = Object.freeze({ ...run.latestAttempt });
  const hasEarlierAttemptGap = hasAnyEarlierAttemptGap(run.attempts, latestOrdinal);
  const historyIncomplete =
    projection.truncated ||
    workflow.status === 'incomplete' ||
    projection.status === 'incomplete' ||
    hasEarlierAttemptGap;

  if (latestOrdinal === 1) {
    return Object.freeze({
      workflowId: run.workflowId,
      runId: run.runId,
      state: 'pending',
      latestAttempt,
      classification: 'pending_without_predecessor',
      previousCompletedAttempt: null,
      previousConclusion: null,
      hasGapBeforeLatest: false,
      hasEarlierAttemptGap: false,
      historyIncomplete:
        projection.truncated ||
        workflow.status === 'incomplete' ||
        projection.status === 'incomplete',
    });
  }

  const predecessorOrdinal = latestOrdinal - 1;
  const immediatePredecessor = run.attempts.find((entry) => entry.attempt === predecessorOrdinal);

  if (!immediatePredecessor) {
    // Do not search backward past a missing attempt ordinal.
    return Object.freeze({
      workflowId: run.workflowId,
      runId: run.runId,
      state: 'pending',
      latestAttempt,
      classification: 'pending_with_missing_predecessor',
      previousCompletedAttempt: null,
      previousConclusion: null,
      hasGapBeforeLatest: true,
      hasEarlierAttemptGap: true,
      historyIncomplete: true,
    });
  }

  if (immediatePredecessor.status !== 'completed' || immediatePredecessor.conclusion === null) {
    // Do not search backward past an uncompleted predecessor attempt.
    return Object.freeze({
      workflowId: run.workflowId,
      runId: run.runId,
      state: 'pending',
      latestAttempt,
      classification: 'pending_with_non_completed_predecessor',
      previousCompletedAttempt: null,
      previousConclusion: null,
      hasGapBeforeLatest: false,
      hasEarlierAttemptGap,
      historyIncomplete,
    });
  }

  const previousCompletedAttempt = Object.freeze({ ...immediatePredecessor });
  const classification = classifyCompletedConclusion(immediatePredecessor.conclusion);

  return Object.freeze({
    workflowId: run.workflowId,
    runId: run.runId,
    state: 'pending',
    latestAttempt,
    classification,
    previousCompletedAttempt,
    previousConclusion: immediatePredecessor.conclusion,
    hasGapBeforeLatest: false,
    hasEarlierAttemptGap,
    historyIncomplete,
  });
}

/**
 * Classifies pending latest attempts in PipelineGuard run history by inspecting only
 * the immediately preceding attempt ordinal (`latestAttempt.attempt - 1`).
 *
 * Delegates repository, head SHA, workflow, duplicate, and size-limit enforcement to
 * {@link projectPipelineRunHistory}. Does not poll Actions, predict final outcomes,
 * search backward past gaps, or override the current pending state when an earlier
 * attempt passed.
 *
 * Internal package-private helper; not exported from `@ctr/evidence`.
 */
export function classifyPendingPipelineRetries(
  request: PipelineRunHistoryRequest,
): PipelinePendingRetryReport {
  const projection = projectPipelineRunHistory(request);
  const counts = createMutableCounts();
  const pendingRuns: PipelinePendingRunEvidence[] = [];
  let hasIncompleteRun = false;

  const workflows: PipelineWorkflowPendingRetryReport[] = projection.workflows.map((workflow) => {
    const workflowPending: PipelinePendingRunEvidence[] = [];
    for (const run of workflow.runs) {
      if (run.state !== 'pending') {
        continue;
      }
      const evidence = classifyPendingRun(run, projection, workflow);
      workflowPending.push(evidence);
      pendingRuns.push(evidence);
      incrementCount(counts, evidence.classification);
      if (
        evidence.historyIncomplete ||
        evidence.classification === 'pending_with_missing_predecessor'
      ) {
        hasIncompleteRun = true;
      }
    }
    return Object.freeze({
      workflowId: workflow.workflowId,
      status: workflow.status,
      pendingRuns: Object.freeze(workflowPending),
    });
  });

  const incompleteHistory =
    projection.truncated || projection.status === 'incomplete' || hasIncompleteRun;

  return Object.freeze({
    status: projection.status,
    scope: Object.freeze({ ...projection.scope }),
    truncated: projection.truncated,
    incompleteHistory,
    deduplicatedCount: projection.deduplicatedCount,
    ignoredOtherHeadCount: projection.ignoredOtherHeadCount,
    ignoredUnrelatedWorkflowCount: projection.ignoredUnrelatedWorkflowCount,
    counts: Object.freeze(counts),
    workflows: Object.freeze(workflows),
    pendingRuns: Object.freeze(pendingRuns),
  });
}
