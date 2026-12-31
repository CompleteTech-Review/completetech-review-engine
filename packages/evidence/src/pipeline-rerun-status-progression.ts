import {
  PipelineRunHistoryError,
  projectPipelineRunHistory,
  type PipelineRunConclusion,
  type PipelineRunHistoryRequest,
  type PipelineRunHistoryProjection,
  type PipelineRunStatus,
} from './pipeline-run-history.js';

export type PipelineRunAttemptProgressionKind =
  | 'pending_status_changed'
  | 'first_completion'
  | 'repeated_terminal_evidence'
  | 'completed_reverted_to_pending'
  | 'completed_conclusion_changed';

/** One deterministic observation for an attempt present in both snapshots. */
export interface PipelineRunAttemptProgression {
  readonly workflowId: string;
  readonly runId: number;
  readonly attempt: number;
  readonly kind: PipelineRunAttemptProgressionKind;
  readonly previousStatus: PipelineRunStatus;
  readonly currentStatus: PipelineRunStatus;
  readonly previousConclusion: PipelineRunConclusion | null;
  readonly currentConclusion: PipelineRunConclusion | null;
}

export interface PipelineRunStatusProgression {
  readonly scope: PipelineRunHistoryProjection['scope'];
  readonly previousTruncated: boolean;
  readonly currentTruncated: boolean;
  readonly observations: readonly PipelineRunAttemptProgression[];
}

function sameScope(
  left: PipelineRunHistoryProjection['scope'],
  right: PipelineRunHistoryProjection['scope'],
): boolean {
  return left.repositoryId === right.repositoryId && left.headSha === right.headSha;
}

function classify(
  previousStatus: PipelineRunStatus,
  previousConclusion: PipelineRunConclusion | null,
  currentStatus: PipelineRunStatus,
  currentConclusion: PipelineRunConclusion | null,
): PipelineRunAttemptProgressionKind | null {
  const wasCompleted = previousStatus === 'completed';
  const isCompleted = currentStatus === 'completed';
  if (!wasCompleted && !isCompleted) {
    return previousStatus === currentStatus ? null : 'pending_status_changed';
  }
  if (!wasCompleted && isCompleted) return 'first_completion';
  if (!isCompleted) return 'completed_reverted_to_pending';
  return previousConclusion === currentConclusion
    ? 'repeated_terminal_evidence'
    : 'completed_conclusion_changed';
}

/**
 * Compares two bounded, caller-supplied history snapshots for matching attempts.
 * Only records present on both sides produce observations, so truncation or page
 * absence cannot imply a run or attempt was removed.
 */
export function comparePipelineRunStatusProgression(
  previousRequest: PipelineRunHistoryRequest,
  currentRequest: PipelineRunHistoryRequest,
): PipelineRunStatusProgression {
  const previous = projectPipelineRunHistory(previousRequest);
  const current = projectPipelineRunHistory(currentRequest);
  if (!sameScope(previous.scope, current.scope)) {
    throw new PipelineRunHistoryError('invalid_scope');
  }

  const previousWorkflows = previous.workflows.map(({ workflowId }) => workflowId);
  const currentWorkflows = current.workflows.map(({ workflowId }) => workflowId);
  if (
    previousWorkflows.length !== currentWorkflows.length ||
    previousWorkflows.some((workflowId, index) => workflowId !== currentWorkflows[index])
  ) {
    throw new PipelineRunHistoryError('invalid_input');
  }

  const priorAttempts = new Map<
    string,
    {
      workflowId: string;
      runId: number;
      attempt: number;
      status: PipelineRunStatus;
      conclusion: PipelineRunConclusion | null;
    }
  >();
  for (const workflow of previous.workflows) {
    for (const run of workflow.runs) {
      for (const attempt of run.attempts) {
        priorAttempts.set(`${workflow.workflowId}\0${run.runId}\0${attempt.attempt}`, {
          workflowId: workflow.workflowId,
          runId: run.runId,
          attempt: attempt.attempt,
          status: attempt.status,
          conclusion: attempt.conclusion,
        });
      }
    }
  }

  const observations: PipelineRunAttemptProgression[] = [];
  for (const workflow of current.workflows) {
    for (const run of workflow.runs) {
      for (const attempt of run.attempts) {
        const key = `${workflow.workflowId}\0${run.runId}\0${attempt.attempt}`;
        const prior = priorAttempts.get(key);
        if (!prior) continue;
        const kind = classify(prior.status, prior.conclusion, attempt.status, attempt.conclusion);
        if (!kind) continue;
        observations.push(
          Object.freeze({
            workflowId: workflow.workflowId,
            runId: run.runId,
            attempt: attempt.attempt,
            kind,
            previousStatus: prior.status,
            currentStatus: attempt.status,
            previousConclusion: prior.conclusion,
            currentConclusion: attempt.conclusion,
          }),
        );
      }
    }
  }

  observations.sort(
    (left, right) =>
      left.workflowId.localeCompare(right.workflowId) ||
      left.runId - right.runId ||
      left.attempt - right.attempt,
  );
  return Object.freeze({
    scope: current.scope,
    previousTruncated: previous.truncated,
    currentTruncated: current.truncated,
    observations: Object.freeze(observations),
  });
}
