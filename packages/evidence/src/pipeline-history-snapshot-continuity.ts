import {
  PipelineRunHistoryError,
  projectPipelineRunHistory,
  type PipelineRunHistoryProjection,
  type PipelineRunHistoryRequest,
  type PipelineRunProjection,
  type PipelineRunScope,
} from './pipeline-run-history.js';

export interface PipelineRunHistorySnapshotComparisonRequest {
  readonly previous: PipelineRunHistoryRequest;
  readonly current: PipelineRunHistoryRequest;
}

export type PipelineRunHistorySnapshotChange =
  | {
      readonly kind: 'completed_attempt_disappeared';
      readonly workflowId: string;
      readonly runId: number;
      readonly attempt: number;
      readonly previousConclusion: NonNullable<PipelineRunProjection['conclusion']>;
      readonly currentConclusion: null;
    }
  | {
      readonly kind: 'completed_attempt_conclusion_changed';
      readonly workflowId: string;
      readonly runId: number;
      readonly attempt: number;
      readonly previousConclusion: NonNullable<PipelineRunProjection['conclusion']>;
      readonly currentConclusion: NonNullable<PipelineRunProjection['conclusion']>;
    };

export interface PipelineRunHistorySnapshotComparison {
  readonly scope: PipelineRunScope;
  readonly previous: PipelineRunHistoryProjection;
  readonly current: PipelineRunHistoryProjection;
  readonly changes: readonly PipelineRunHistorySnapshotChange[];
}

function assertSameObservationScope(
  previous: PipelineRunHistoryProjection,
  current: PipelineRunHistoryProjection,
): void {
  if (
    previous.scope.repositoryId !== current.scope.repositoryId ||
    previous.scope.headSha !== current.scope.headSha
  ) {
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
}

interface ObservedAttempt {
  readonly status: string;
  readonly conclusion: PipelineRunProjection['conclusion'];
}

function observedAttempts(projection: PipelineRunHistoryProjection): Map<string, ObservedAttempt> {
  const attempts = new Map<string, ObservedAttempt>();
  for (const workflow of projection.workflows) {
    for (const run of workflow.runs) {
      for (const attempt of run.attempts) {
        attempts.set(`${workflow.workflowId}\u0000${run.runId}\u0000${attempt.attempt}`, {
          status: attempt.status,
          conclusion: attempt.conclusion,
        });
      }
    }
  }
  return attempts;
}

/**
 * Compares two independently projected, caller-authorized Actions history observations.
 * A truncated current observation can show changed conclusions, but cannot establish
 * that an earlier completed attempt disappeared.
 */
export function comparePipelineRunHistorySnapshots(
  request: PipelineRunHistorySnapshotComparisonRequest,
): PipelineRunHistorySnapshotComparison {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new PipelineRunHistoryError('invalid_input');
  }
  const previous = projectPipelineRunHistory(request.previous);
  const current = projectPipelineRunHistory(request.current);
  assertSameObservationScope(previous, current);

  const previousAttempts = observedAttempts(previous);
  const currentAttempts = observedAttempts(current);
  const changes: PipelineRunHistorySnapshotChange[] = [];

  for (const [identity, previousAttempt] of previousAttempts) {
    if (previousAttempt.status !== 'completed' || previousAttempt.conclusion === null) continue;
    const [workflowId, runIdText, attemptText] = identity.split('\u0000');
    const runId = Number(runIdText);
    const attempt = Number(attemptText);
    const currentAttempt = currentAttempts.get(identity);
    if (currentAttempt) {
      if (
        currentAttempt.status === 'completed' &&
        currentAttempt.conclusion !== null &&
        currentAttempt.conclusion !== previousAttempt.conclusion
      ) {
        changes.push(
          Object.freeze({
            kind: 'completed_attempt_conclusion_changed',
            workflowId: workflowId!,
            runId,
            attempt,
            previousConclusion: previousAttempt.conclusion,
            currentConclusion: currentAttempt.conclusion,
          }),
        );
      }
    } else if (!current.truncated) {
      changes.push(
        Object.freeze({
          kind: 'completed_attempt_disappeared',
          workflowId: workflowId!,
          runId,
          attempt,
          previousConclusion: previousAttempt.conclusion,
          currentConclusion: null,
        }),
      );
    }
  }

  return Object.freeze({
    scope: previous.scope,
    previous,
    current,
    changes: Object.freeze(changes),
  });
}
