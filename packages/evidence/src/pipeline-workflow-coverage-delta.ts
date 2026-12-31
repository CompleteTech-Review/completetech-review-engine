import {
  PipelineRunHistoryError,
  type PipelineRunHistoryProjection,
} from './pipeline-run-history.js';

export type PipelineWorkflowCoverageChange = 'lost' | 'new' | 'retained' | 'missing';

export interface PipelineWorkflowCoverageDeltaRequest {
  readonly before: PipelineRunHistoryProjection;
  readonly after: PipelineRunHistoryProjection;
}

export interface PipelineWorkflowCoverageDeltaEntry {
  readonly workflowId: string;
  readonly change: PipelineWorkflowCoverageChange;
  readonly beforeStatus: PipelineRunHistoryProjection['status'] | null;
  readonly afterStatus: PipelineRunHistoryProjection['status'] | null;
}

export interface PipelineWorkflowCoverageDelta {
  readonly repositoryId: number;
  readonly beforeHeadSha: string;
  readonly afterHeadSha: string;
  readonly historyComplete: boolean;
  readonly beforeStatus: PipelineRunHistoryProjection['status'];
  readonly afterStatus: PipelineRunHistoryProjection['status'];
  readonly lostWorkflowIds: readonly string[];
  readonly newlyObservedWorkflowIds: readonly string[];
  readonly retainedWorkflowIds: readonly string[];
  readonly entries: readonly PipelineWorkflowCoverageDeltaEntry[];
}

/** Compares two already-projected, caller-authorized Actions histories without I/O. */
export function comparePipelineWorkflowCoverageDelta(
  request: PipelineWorkflowCoverageDeltaRequest,
): PipelineWorkflowCoverageDelta {
  if (!request || typeof request !== 'object' || !request.before || !request.after) {
    throw new PipelineRunHistoryError('invalid_input');
  }
  const { before, after } = request;
  if (before.scope.repositoryId !== after.scope.repositoryId) {
    throw new PipelineRunHistoryError('invalid_scope');
  }

  const beforeWorkflows = new Map(
    before.workflows.map((workflow) => [workflow.workflowId, workflow]),
  );
  const afterWorkflows = new Map(
    after.workflows.map((workflow) => [workflow.workflowId, workflow]),
  );
  const workflowIds = [...beforeWorkflows.keys()].sort();
  if (
    workflowIds.length !== afterWorkflows.size ||
    workflowIds.some((workflowId) => !afterWorkflows.has(workflowId))
  ) {
    throw new PipelineRunHistoryError('invalid_input');
  }

  const historyComplete = !before.truncated && !after.truncated;
  const lostWorkflowIds: string[] = [];
  const newlyObservedWorkflowIds: string[] = [];
  const retainedWorkflowIds: string[] = [];
  const entries = workflowIds.map((workflowId): PipelineWorkflowCoverageDeltaEntry => {
    const beforeWorkflow = beforeWorkflows.get(workflowId)!;
    const afterWorkflow = afterWorkflows.get(workflowId)!;
    const wasObserved = beforeWorkflow.runs.length > 0;
    const isObserved = afterWorkflow.runs.length > 0;
    let change: PipelineWorkflowCoverageChange;

    if (wasObserved && isObserved) {
      change = 'retained';
      retainedWorkflowIds.push(workflowId);
    } else if (!wasObserved && isObserved) {
      change = 'new';
      newlyObservedWorkflowIds.push(workflowId);
    } else if (wasObserved && !isObserved && historyComplete) {
      change = 'lost';
      lostWorkflowIds.push(workflowId);
    } else {
      change = 'missing';
    }

    return Object.freeze({
      workflowId,
      change,
      beforeStatus: beforeWorkflow.status,
      afterStatus: afterWorkflow.status,
    });
  });

  return Object.freeze({
    repositoryId: before.scope.repositoryId,
    beforeHeadSha: before.scope.headSha,
    afterHeadSha: after.scope.headSha,
    historyComplete,
    beforeStatus: before.status,
    afterStatus: after.status,
    lostWorkflowIds: Object.freeze(lostWorkflowIds),
    newlyObservedWorkflowIds: Object.freeze(newlyObservedWorkflowIds),
    retainedWorkflowIds: Object.freeze(retainedWorkflowIds),
    entries: Object.freeze(entries),
  });
}
