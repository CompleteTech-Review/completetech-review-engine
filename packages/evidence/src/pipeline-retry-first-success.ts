import {
  PipelineRunHistoryError,
  type PipelineRunHistoryProjection,
} from './pipeline-run-history.js';
import type { PipelineAttemptCoverageReport } from './pipeline-attempt-coverage.js';

export type PipelineFirstSuccessStatus = 'proven' | 'uncertain' | 'no_success' | 'pending';

export interface PipelineRetryFirstSuccessRun {
  readonly workflowId: string;
  readonly runId: number;
  /** Earliest observed successful attempt, even when earlier attempts are missing. */
  readonly firstSuccessAttempt: number | null;
  readonly firstSuccessStatus: PipelineFirstSuccessStatus;
  /** Latest conclusion is retained independently from the first observed success. */
  readonly latestAttempt: PipelineRunHistoryProjection['workflows'][number]['runs'][number]['latestAttempt'];
  readonly state: 'pending' | 'completed';
  readonly conclusion: PipelineRunHistoryProjection['workflows'][number]['runs'][number]['conclusion'];
  readonly missingIntervals: PipelineAttemptCoverageReport['workflows'][number]['runs'][number]['missingIntervals'];
}

export interface PipelineRetryFirstSuccessReport {
  readonly status: PipelineRunHistoryProjection['status'];
  readonly scope: PipelineRunHistoryProjection['scope'];
  readonly truncated: boolean;
  readonly uncertainRunCount: number;
  readonly workflows: readonly {
    readonly workflowId: string;
    readonly absent: boolean;
    readonly runs: readonly PipelineRetryFirstSuccessRun[];
  }[];
}

/** Combines normalized history with its attempt-coverage projection, without inferring outcomes for gaps. */
export function assessPipelineRetryFirstSuccess(
  history: PipelineRunHistoryProjection,
  coverage: PipelineAttemptCoverageReport,
): PipelineRetryFirstSuccessReport {
  if (
    !history ||
    typeof history !== 'object' ||
    !coverage ||
    typeof coverage !== 'object' ||
    history.scope.repositoryId !== coverage.scope.repositoryId ||
    history.scope.headSha !== coverage.scope.headSha ||
    history.workflows.length !== coverage.workflows.length
  ) {
    throw new PipelineRunHistoryError('invalid_input');
  }

  let uncertainRunCount = 0;
  const workflows = history.workflows.map((workflow, workflowIndex) => {
    const coverageWorkflow = coverage.workflows[workflowIndex];
    if (
      !coverageWorkflow ||
      coverageWorkflow.workflowId !== workflow.workflowId ||
      coverageWorkflow.runs.length !== workflow.runs.length
    ) {
      throw new PipelineRunHistoryError('invalid_input');
    }
    const runs = workflow.runs.map((run, runIndex) => {
      const covered = coverageWorkflow.runs[runIndex];
      if (!covered || covered.runId !== run.runId || covered.workflowId !== run.workflowId) {
        throw new PipelineRunHistoryError('invalid_input');
      }
      const firstSuccessAttempt =
        run.attempts.find(
          (attempt) => attempt.status === 'completed' && attempt.conclusion === 'success',
        )?.attempt ?? null;
      let firstSuccessStatus: PipelineFirstSuccessStatus;
      if (firstSuccessAttempt !== null) {
        firstSuccessStatus = covered.missingIntervals.some(
          (interval) => interval.start < firstSuccessAttempt,
        )
          ? 'uncertain'
          : 'proven';
      } else if (run.state === 'pending') {
        firstSuccessStatus = 'pending';
      } else if (covered.hasAttemptGaps || history.truncated) {
        firstSuccessStatus = 'uncertain';
      } else {
        firstSuccessStatus = 'no_success';
      }
      if (firstSuccessStatus === 'uncertain') uncertainRunCount += 1;
      return Object.freeze({
        workflowId: run.workflowId,
        runId: run.runId,
        firstSuccessAttempt,
        firstSuccessStatus,
        latestAttempt: run.latestAttempt,
        state: run.state,
        conclusion: run.conclusion,
        missingIntervals: covered.missingIntervals,
      });
    });
    return Object.freeze({
      workflowId: workflow.workflowId,
      absent: runs.length === 0,
      runs: Object.freeze(runs),
    });
  });

  return Object.freeze({
    status: history.status,
    scope: Object.freeze({ ...history.scope }),
    truncated: history.truncated,
    uncertainRunCount,
    workflows: Object.freeze(workflows),
  });
}
