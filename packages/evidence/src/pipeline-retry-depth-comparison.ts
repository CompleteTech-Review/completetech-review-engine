import {
  PipelineRunHistoryError,
  projectPipelineRunHistory,
  type PipelineRunHistoryRecord,
  type PipelineRunHistoryStatus,
  type PipelineRunScope,
} from './pipeline-run-history.js';
import { assessPipelineAttemptCoverage } from './pipeline-attempt-coverage.js';

export interface PipelineRetryDepthSideInput {
  readonly scope: PipelineRunScope;
  readonly records: readonly PipelineRunHistoryRecord[];
  readonly truncated?: boolean;
}

export interface PipelineRetryDepthComparisonRequest {
  readonly workflowIds: readonly string[];
  readonly baseline: PipelineRetryDepthSideInput;
  readonly current: PipelineRetryDepthSideInput;
}

export type PipelineRetryDepthSideStatus =
  'comparable' | 'truncated' | 'absent' | 'pending' | 'unsuccessful' | 'gapped';

export interface PipelineRetryDepthRun {
  readonly runId: number;
  readonly attempt: number;
}

export interface PipelineRetryDepthSideSummary {
  readonly status: PipelineRetryDepthSideStatus;
  readonly historyStatus: PipelineRunHistoryStatus;
  readonly maximumAttempt: number | null;
  readonly runs: readonly PipelineRetryDepthRun[];
}

export interface PipelineRetryDepthWorkflowComparison {
  readonly workflowId: string;
  readonly baseline: PipelineRetryDepthSideSummary;
  readonly current: PipelineRetryDepthSideSummary;
  readonly comparison: 'increase' | 'decrease' | 'unchanged' | 'withheld';
}

export interface PipelineRetryDepthComparison {
  readonly repositoryId: number;
  readonly baselineScope: PipelineRunScope;
  readonly currentScope: PipelineRunScope;
  readonly baselineTruncated: boolean;
  readonly currentTruncated: boolean;
  readonly baselineDeduplicatedCount: number;
  readonly currentDeduplicatedCount: number;
  readonly workflows: readonly PipelineRetryDepthWorkflowComparison[];
}

function summarizeSide(
  workflow: ReturnType<typeof projectPipelineRunHistory>['workflows'][number],
  truncated: boolean,
  coverage: ReturnType<typeof assessPipelineAttemptCoverage>['workflows'][number],
): PipelineRetryDepthSideSummary {
  let status: PipelineRetryDepthSideStatus;
  if (truncated) {
    status = 'truncated';
  } else if (workflow.runs.length === 0) {
    status = 'absent';
  } else if (workflow.runs.some((run) => run.state === 'pending')) {
    status = 'pending';
  } else if (coverage.hasAttemptGaps) {
    status = 'gapped';
  } else if (workflow.runs.some((run) => run.conclusion !== 'success')) {
    status = 'unsuccessful';
  } else {
    status = 'comparable';
  }

  const successfulRuns =
    status === 'comparable'
      ? workflow.runs.map((run) => ({ runId: run.runId, attempt: run.latestAttempt.attempt }))
      : [];
  const maximumAttempt = successfulRuns.reduce<number | null>(
    (maximum, run) => (maximum === null || run.attempt > maximum ? run.attempt : maximum),
    null,
  );
  const runs = successfulRuns
    .filter((run) => run.attempt === maximumAttempt)
    .sort((left, right) => left.runId - right.runId);

  return Object.freeze({
    status,
    historyStatus: workflow.status,
    maximumAttempt,
    runs: Object.freeze(runs.map((run) => Object.freeze(run))),
  });
}

/** Compares observed retry depth across two offline, separately scoped histories. */
export function comparePipelineRetryDepth(
  request: PipelineRetryDepthComparisonRequest,
): PipelineRetryDepthComparison {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new PipelineRunHistoryError('invalid_input');
  }
  if (!request.baseline || !request.current) {
    throw new PipelineRunHistoryError('invalid_input');
  }

  const baseline = projectPipelineRunHistory({
    scope: request.baseline.scope,
    workflowIds: request.workflowIds,
    records: request.baseline.records,
    ...(request.baseline.truncated !== undefined ? { truncated: request.baseline.truncated } : {}),
  });
  const current = projectPipelineRunHistory({
    scope: request.current.scope,
    workflowIds: request.workflowIds,
    records: request.current.records,
    ...(request.current.truncated !== undefined ? { truncated: request.current.truncated } : {}),
  });
  if (baseline.scope.repositoryId !== current.scope.repositoryId) {
    throw new PipelineRunHistoryError('invalid_scope');
  }

  const baselineCoverage = assessPipelineAttemptCoverage(baseline);
  const currentCoverage = assessPipelineAttemptCoverage(current);
  const currentById = new Map(current.workflows.map((workflow) => [workflow.workflowId, workflow]));
  const baselineCoverageById = new Map(
    baselineCoverage.workflows.map((workflow) => [workflow.workflowId, workflow]),
  );
  const currentCoverageById = new Map(
    currentCoverage.workflows.map((workflow) => [workflow.workflowId, workflow]),
  );

  const workflows = baseline.workflows.map((baselineWorkflow) => {
    const currentWorkflow = currentById.get(baselineWorkflow.workflowId);
    if (!currentWorkflow) throw new PipelineRunHistoryError('invalid_input');
    const baselineSummary = summarizeSide(
      baselineWorkflow,
      baseline.truncated,
      baselineCoverageById.get(baselineWorkflow.workflowId)!,
    );
    const currentSummary = summarizeSide(
      currentWorkflow,
      current.truncated,
      currentCoverageById.get(baselineWorkflow.workflowId)!,
    );
    let comparison: PipelineRetryDepthWorkflowComparison['comparison'] = 'withheld';
    if (baselineSummary.status === 'comparable' && currentSummary.status === 'comparable') {
      if (currentSummary.maximumAttempt! > baselineSummary.maximumAttempt!) comparison = 'increase';
      else if (currentSummary.maximumAttempt! < baselineSummary.maximumAttempt!)
        comparison = 'decrease';
      else comparison = 'unchanged';
    }
    return Object.freeze({
      workflowId: baselineWorkflow.workflowId,
      baseline: baselineSummary,
      current: currentSummary,
      comparison,
    });
  });

  return Object.freeze({
    repositoryId: baseline.scope.repositoryId,
    baselineScope: baseline.scope,
    currentScope: current.scope,
    baselineTruncated: baseline.truncated,
    currentTruncated: current.truncated,
    baselineDeduplicatedCount: baseline.deduplicatedCount,
    currentDeduplicatedCount: current.deduplicatedCount,
    workflows: Object.freeze(workflows),
  });
}
