import {
  PipelineRunHistoryError,
  projectPipelineRunHistory,
  type PipelineRunConclusion,
  type PipelineRunHistoryRecord,
  type PipelineRunScope,
} from './pipeline-run-history.js';

const FAILURE_CONCLUSIONS: ReadonlySet<PipelineRunConclusion> = new Set([
  'failure',
  'timed_out',
  'startup_failure',
]);

export interface PipelineRetryOscillationRequest {
  readonly scope: PipelineRunScope;
  readonly workflowIds: readonly string[];
  readonly records: readonly PipelineRunHistoryRecord[];
  readonly truncated?: boolean;
}

export interface PipelineRetryOscillationWitness {
  readonly workflowId: string;
  readonly runId: number;
  readonly precedingFailure: {
    readonly attempt: number;
    readonly conclusion: PipelineRunConclusion;
  };
  readonly successfulAttempts: readonly number[];
  readonly renewedFailure: { readonly attempt: number; readonly conclusion: PipelineRunConclusion };
}

export interface PipelineRetryOscillationWorkflow {
  readonly workflowId: string;
  readonly recurrenceCount: number;
  readonly recurrences: readonly PipelineRetryOscillationWitness[];
  readonly complete: boolean;
}

export interface PipelineRetryOscillationProjection {
  readonly repositoryId: number;
  readonly headSha: string;
  readonly status: 'observed' | 'none' | 'incomplete';
  readonly truncated: boolean;
  readonly recurrenceCount: number;
  readonly workflowsWithRecurrence: number;
  readonly workflows: readonly PipelineRetryOscillationWorkflow[];
  readonly deduplicatedCount: number;
  readonly ignoredOtherHeadCount: number;
  readonly ignoredUnrelatedWorkflowCount: number;
}

/** Finds observed failure/success/failure retry oscillations in supplied local history. */
export function projectPipelineRetryOscillation(
  request: PipelineRetryOscillationRequest,
): PipelineRetryOscillationProjection {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new PipelineRunHistoryError('invalid_input');
  }
  const projection = projectPipelineRunHistory(request);
  const workflows = projection.workflows.map((workflow): PipelineRetryOscillationWorkflow => {
    const recurrences: PipelineRetryOscillationWitness[] = [];
    for (const run of workflow.runs) {
      let precedingFailure: { attempt: number; conclusion: PipelineRunConclusion } | undefined;
      let successfulAttempts: number[] = [];
      let previousAttempt: number | undefined;
      for (const attempt of run.attempts) {
        if (previousAttempt !== undefined && attempt.attempt !== previousAttempt + 1) {
          precedingFailure = undefined;
          successfulAttempts = [];
        }
        previousAttempt = attempt.attempt;
        if (attempt.status !== 'completed' || attempt.conclusion === null) {
          precedingFailure = undefined;
          successfulAttempts = [];
          continue;
        }
        if (FAILURE_CONCLUSIONS.has(attempt.conclusion)) {
          if (precedingFailure && successfulAttempts.length > 0) {
            recurrences.push(
              Object.freeze({
                workflowId: workflow.workflowId,
                runId: run.runId,
                precedingFailure: Object.freeze(precedingFailure),
                successfulAttempts: Object.freeze(successfulAttempts),
                renewedFailure: Object.freeze({
                  attempt: attempt.attempt,
                  conclusion: attempt.conclusion,
                }),
              }),
            );
          }
          precedingFailure = { attempt: attempt.attempt, conclusion: attempt.conclusion };
          successfulAttempts = [];
        } else if (attempt.conclusion === 'success') {
          if (precedingFailure) successfulAttempts.push(attempt.attempt);
        } else {
          precedingFailure = undefined;
          successfulAttempts = [];
        }
      }
    }
    return Object.freeze({
      workflowId: workflow.workflowId,
      recurrenceCount: recurrences.length,
      recurrences: Object.freeze(recurrences),
      complete:
        !projection.truncated && workflow.status !== 'pending' && workflow.status !== 'missing',
    });
  });
  const recurrenceCount = workflows.reduce(
    (count, workflow) => count + workflow.recurrenceCount,
    0,
  );
  return Object.freeze({
    repositoryId: projection.scope.repositoryId,
    headSha: projection.scope.headSha,
    status:
      recurrenceCount > 0
        ? 'observed'
        : workflows.some((workflow) => !workflow.complete)
          ? 'incomplete'
          : 'none',
    truncated: projection.truncated,
    recurrenceCount,
    workflowsWithRecurrence: workflows.filter((workflow) => workflow.recurrenceCount > 0).length,
    workflows: Object.freeze(workflows),
    deduplicatedCount: projection.deduplicatedCount,
    ignoredOtherHeadCount: projection.ignoredOtherHeadCount,
    ignoredUnrelatedWorkflowCount: projection.ignoredUnrelatedWorkflowCount,
  });
}
