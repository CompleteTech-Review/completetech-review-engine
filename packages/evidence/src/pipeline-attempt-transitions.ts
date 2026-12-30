import {
  projectPipelineRunHistory,
  type PipelineRunHistoryRequest,
  type PipelineRunAttempt,
  type PipelineRunHistoryProjection,
} from './pipeline-run-history.js';

export type PipelineAttemptRecovery = 'not_applicable' | 'pending' | 'recovered' | 'not_recovered';

export interface PipelineAttemptTransition {
  readonly workflowId: string;
  readonly runId: number;
  readonly latestAttempt: PipelineRunAttempt;
  readonly attempts: readonly PipelineRunAttempt[];
  readonly recovery: PipelineAttemptRecovery;
  /** True when this run's attempt numbers contain a gap or start after attempt 1. */
  readonly partial: boolean;
}

export interface PipelineAttemptTransitionsProjection {
  readonly scope: PipelineRunHistoryProjection['scope'];
  readonly historyStatus: PipelineRunHistoryProjection['status'];
  readonly partial: boolean;
  readonly runs: readonly PipelineAttemptTransition[];
  readonly deduplicatedCount: number;
  readonly ignoredOtherHeadCount: number;
  readonly ignoredUnrelatedWorkflowCount: number;
}

function hasAttemptGap(attempts: readonly PipelineRunAttempt[]): boolean {
  return attempts.some((attempt, index) => attempt.attempt !== index + 1);
}

function recoveryFor(attempts: readonly PipelineRunAttempt[]): PipelineAttemptRecovery {
  const hasFailure = attempts.some(
    (attempt) => attempt.status === 'completed' && attempt.conclusion === 'failure',
  );
  if (!hasFailure) return 'not_applicable';

  const latest = attempts[attempts.length - 1]!;
  if (latest.status !== 'completed') return 'pending';
  if (latest.conclusion === 'success') return 'recovered';
  return 'not_recovered';
}

/**
 * Projects normalized run attempts into same-run failure and retry transitions.
 * All input validation, scope checks, bounds and duplicate rules are delegated
 * to the canonical pipeline run history projector.
 */
export function projectPipelineAttemptTransitions(
  request: PipelineRunHistoryRequest,
): PipelineAttemptTransitionsProjection {
  const history = projectPipelineRunHistory(request);
  const runs = history.workflows.flatMap((workflow) =>
    workflow.runs.map((run) => {
      const attempts = run.attempts;
      return Object.freeze({
        workflowId: run.workflowId,
        runId: run.runId,
        latestAttempt: run.latestAttempt,
        attempts,
        recovery: recoveryFor(attempts),
        partial: hasAttemptGap(attempts),
      });
    }),
  );

  return Object.freeze({
    scope: history.scope,
    historyStatus: history.status,
    partial: history.status === 'incomplete' || runs.some((run) => run.partial),
    runs: Object.freeze(runs),
    deduplicatedCount: history.deduplicatedCount,
    ignoredOtherHeadCount: history.ignoredOtherHeadCount,
    ignoredUnrelatedWorkflowCount: history.ignoredUnrelatedWorkflowCount,
  });
}
