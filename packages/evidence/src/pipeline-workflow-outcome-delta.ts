import {
  PipelineRunHistoryError,
  projectPipelineRunHistory,
  type PipelineRunConclusion,
  type PipelineRunHistoryRecord,
  type PipelineRunHistoryStatus,
  type PipelineRunScope,
  type PipelineRunStatus,
  type PipelineWorkflowHistory,
} from './pipeline-run-history.js';

const FAILURE_CONCLUSIONS: ReadonlySet<PipelineRunConclusion> = new Set<PipelineRunConclusion>([
  'failure',
  'timed_out',
  'startup_failure',
]);

export type PipelineWorkflowDeltaOutcome =
  | 'newly_failing'
  | 'all_success'
  | 'still_failing'
  | 'recovered_to_success'
  | 'non_success'
  | 'pending'
  | 'incomplete'
  | 'missing';

export interface PipelineWorkflowOutcomeDeltaSideInput {
  readonly scope: PipelineRunScope;
  readonly records: readonly PipelineRunHistoryRecord[];
  readonly truncated?: boolean;
}

export interface PipelineWorkflowOutcomeDeltaRequest {
  readonly workflowIds: readonly string[];
  readonly baseline: PipelineWorkflowOutcomeDeltaSideInput;
  readonly current: PipelineWorkflowOutcomeDeltaSideInput;
}

export interface PipelineRunOutcomeEvidence {
  readonly workflowId: string;
  readonly runId: number;
  readonly attempt: number;
  readonly state: 'pending' | 'completed';
  readonly status: PipelineRunStatus;
  readonly conclusion: PipelineRunConclusion | null;
}

export interface PipelineWorkflowSideSummary {
  readonly status: PipelineRunHistoryStatus;
  readonly allSuccess: boolean;
  readonly hasFailure: boolean;
  readonly hasPending: boolean;
  readonly hasNonSuccess: boolean;
  readonly runs: readonly PipelineRunOutcomeEvidence[];
  readonly failureRuns: readonly PipelineRunOutcomeEvidence[];
  readonly nonSuccessRuns: readonly PipelineRunOutcomeEvidence[];
  readonly pendingRuns: readonly PipelineRunOutcomeEvidence[];
}

export interface PipelineNewlyFailingWorkflow {
  readonly workflowId: string;
  readonly baselineRuns: readonly PipelineRunOutcomeEvidence[];
  readonly contributingFailures: readonly PipelineRunOutcomeEvidence[];
  readonly currentHasPending: boolean;
  readonly currentHasNonSuccess: boolean;
  readonly currentTruncated: boolean;
}

export interface PipelineWorkflowOutcomeDelta {
  readonly workflowId: string;
  readonly baseline: PipelineWorkflowSideSummary;
  readonly current: PipelineWorkflowSideSummary;
  readonly newlyObservedFailure: boolean;
  readonly contributingFailures: readonly PipelineRunOutcomeEvidence[];
  readonly outcome: PipelineWorkflowDeltaOutcome;
}

export interface PipelineWorkflowOutcomeDeltaProjection {
  readonly repositoryId: number;
  readonly baselineScope: PipelineRunScope;
  readonly currentScope: PipelineRunScope;
  readonly baselineStatus: PipelineRunHistoryStatus;
  readonly currentStatus: PipelineRunHistoryStatus;
  readonly baselineTruncated: boolean;
  readonly currentTruncated: boolean;
  readonly newlyFailingWorkflows: readonly PipelineNewlyFailingWorkflow[];
  readonly workflows: readonly PipelineWorkflowOutcomeDelta[];
  readonly baselineDeduplicatedCount: number;
  readonly currentDeduplicatedCount: number;
  readonly baselineIgnoredOtherHeadCount: number;
  readonly currentIgnoredOtherHeadCount: number;
  readonly baselineIgnoredUnrelatedWorkflowCount: number;
  readonly currentIgnoredUnrelatedWorkflowCount: number;
}

function isFailureConclusion(conclusion: PipelineRunConclusion | null): boolean {
  return conclusion !== null && FAILURE_CONCLUSIONS.has(conclusion);
}

function isNonSuccessConclusion(conclusion: PipelineRunConclusion | null): boolean {
  return conclusion !== null && conclusion !== 'success' && !FAILURE_CONCLUSIONS.has(conclusion);
}

function summarizeWorkflowSide(workflow: PipelineWorkflowHistory): PipelineWorkflowSideSummary {
  const runs: PipelineRunOutcomeEvidence[] = workflow.runs.map((run) =>
    Object.freeze({
      workflowId: run.workflowId,
      runId: run.runId,
      attempt: run.latestAttempt.attempt,
      state: run.state,
      status: run.latestAttempt.status,
      conclusion: run.latestAttempt.conclusion,
    }),
  );

  const failureRuns = runs.filter(
    (run) => run.state === 'completed' && isFailureConclusion(run.conclusion),
  );
  const nonSuccessRuns = runs.filter(
    (run) => run.state === 'completed' && isNonSuccessConclusion(run.conclusion),
  );
  const pendingRuns = runs.filter((run) => run.state === 'pending');

  const allSuccess =
    workflow.status === 'completed' &&
    runs.length > 0 &&
    runs.every((run) => run.state === 'completed' && run.conclusion === 'success');

  return Object.freeze({
    status: workflow.status,
    allSuccess,
    hasFailure: failureRuns.length > 0,
    hasPending: pendingRuns.length > 0,
    hasNonSuccess: nonSuccessRuns.length > 0,
    runs: Object.freeze(runs),
    failureRuns: Object.freeze(failureRuns),
    nonSuccessRuns: Object.freeze(nonSuccessRuns),
    pendingRuns: Object.freeze(pendingRuns),
  });
}

function classifyOutcome(
  baseline: PipelineWorkflowSideSummary,
  current: PipelineWorkflowSideSummary,
): PipelineWorkflowDeltaOutcome {
  if (baseline.allSuccess && current.hasFailure) {
    return 'newly_failing';
  }
  if (current.status === 'missing') {
    return 'missing';
  }
  if (current.status === 'incomplete') {
    return 'incomplete';
  }
  if (current.hasPending) {
    return 'pending';
  }
  if (current.hasFailure) {
    return 'still_failing';
  }
  if (current.allSuccess && baseline.hasFailure) {
    return 'recovered_to_success';
  }
  if (current.allSuccess) {
    return 'all_success';
  }
  return 'non_success';
}

function validateSideInput(value: unknown): asserts value is PipelineWorkflowOutcomeDeltaSideInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PipelineRunHistoryError('invalid_input');
  }
}

/**
 * Compares offline Actions run history projections across two supplied heads for the
 * same repository and expected workflow inventory.
 *
 * Distinct runs within a workflow are retained independently and are never ordered
 * chronologically or superseded by numeric run ID. Only attempts within the same run
 * are resolved to their latest attempt via {@link projectPipelineRunHistory}.
 *
 * This internal static-review helper performs no GitHub Actions reads, executes no
 * workflows, and makes no reproduction claims.
 */
export function projectPipelineWorkflowOutcomeDelta(
  request: PipelineWorkflowOutcomeDeltaRequest,
): PipelineWorkflowOutcomeDeltaProjection {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new PipelineRunHistoryError('invalid_input');
  }
  validateSideInput(request.baseline);
  validateSideInput(request.current);

  const baselineProjection = projectPipelineRunHistory({
    scope: request.baseline.scope,
    workflowIds: request.workflowIds,
    records: request.baseline.records,
    ...(request.baseline.truncated !== undefined ? { truncated: request.baseline.truncated } : {}),
  });

  const currentProjection = projectPipelineRunHistory({
    scope: request.current.scope,
    workflowIds: request.workflowIds,
    records: request.current.records,
    ...(request.current.truncated !== undefined ? { truncated: request.current.truncated } : {}),
  });

  if (baselineProjection.scope.repositoryId !== currentProjection.scope.repositoryId) {
    throw new PipelineRunHistoryError('invalid_scope');
  }

  const currentByWorkflow = new Map<string, PipelineWorkflowHistory>(
    currentProjection.workflows.map((workflow) => [workflow.workflowId, workflow]),
  );

  const workflows: PipelineWorkflowOutcomeDelta[] = [];
  const newlyFailingWorkflows: PipelineNewlyFailingWorkflow[] = [];

  for (const baselineWorkflow of baselineProjection.workflows) {
    const currentWorkflow = currentByWorkflow.get(baselineWorkflow.workflowId)!;
    const baselineSummary = summarizeWorkflowSide(baselineWorkflow);
    const currentSummary = summarizeWorkflowSide(currentWorkflow);

    const newlyObservedFailure = baselineSummary.allSuccess && currentSummary.hasFailure;
    const contributingFailures = newlyObservedFailure
      ? currentSummary.failureRuns
      : Object.freeze([]);
    const outcome = classifyOutcome(baselineSummary, currentSummary);

    workflows.push(
      Object.freeze({
        workflowId: baselineWorkflow.workflowId,
        baseline: baselineSummary,
        current: currentSummary,
        newlyObservedFailure,
        contributingFailures,
        outcome,
      }),
    );

    if (newlyObservedFailure) {
      newlyFailingWorkflows.push(
        Object.freeze({
          workflowId: baselineWorkflow.workflowId,
          baselineRuns: baselineSummary.runs,
          contributingFailures,
          currentHasPending: currentSummary.hasPending,
          currentHasNonSuccess: currentSummary.hasNonSuccess,
          currentTruncated: currentProjection.truncated,
        }),
      );
    }
  }

  return Object.freeze({
    repositoryId: baselineProjection.scope.repositoryId,
    baselineScope: baselineProjection.scope,
    currentScope: currentProjection.scope,
    baselineStatus: baselineProjection.status,
    currentStatus: currentProjection.status,
    baselineTruncated: baselineProjection.truncated,
    currentTruncated: currentProjection.truncated,
    newlyFailingWorkflows: Object.freeze(newlyFailingWorkflows),
    workflows: Object.freeze(workflows),
    baselineDeduplicatedCount: baselineProjection.deduplicatedCount,
    currentDeduplicatedCount: currentProjection.deduplicatedCount,
    baselineIgnoredOtherHeadCount: baselineProjection.ignoredOtherHeadCount,
    currentIgnoredOtherHeadCount: currentProjection.ignoredOtherHeadCount,
    baselineIgnoredUnrelatedWorkflowCount: baselineProjection.ignoredUnrelatedWorkflowCount,
    currentIgnoredUnrelatedWorkflowCount: currentProjection.ignoredUnrelatedWorkflowCount,
  });
}
