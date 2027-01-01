import {
  PIPELINE_RUN_HISTORY_MAX_RECORDS,
  PIPELINE_RUN_HISTORY_MAX_WORKFLOWS,
  type PipelineRunAttempt,
  type PipelineRunConclusion,
  type PipelineRunHistoryProjection,
  type PipelineRunScope,
  type PipelineRunStatus,
} from './pipeline-run-history.js';
import { unsafeCharacters } from './sarif.js';

const MAX_WORKFLOW_ID_LENGTH = 256;

const RUN_STATUSES = new Set<PipelineRunStatus>([
  'queued',
  'in_progress',
  'waiting',
  'requested',
  'pending',
  'completed',
]);

const RUN_CONCLUSIONS = new Set<PipelineRunConclusion>([
  'success',
  'failure',
  'cancelled',
  'skipped',
  'timed_out',
  'action_required',
  'neutral',
  'stale',
  'startup_failure',
]);

export type PipelineRepeatedOutcomeReversalErrorReason = 'invalid_input' | 'size_limit';

export class PipelineRepeatedOutcomeReversalError extends Error {
  constructor(readonly reason: PipelineRepeatedOutcomeReversalErrorReason) {
    super(`Pipeline repeated outcome reversal ${reason}`);
    this.name = 'PipelineRepeatedOutcomeReversalError';
  }
}

export type PipelineOutcomeDirection = 'failure_to_success' | 'success_to_failure';

export type PipelineExplicitOutcome = 'success' | 'failure';

export interface PipelineOutcomeTransition {
  readonly fromAttempt: number;
  readonly toAttempt: number;
  readonly fromConclusion: PipelineExplicitOutcome;
  readonly toConclusion: PipelineExplicitOutcome;
  readonly direction: PipelineOutcomeDirection;
}

export interface PipelineRepeatedOutcomeReversal {
  readonly workflowId: string;
  readonly runId: number;
  readonly firstTransition: PipelineOutcomeTransition;
  readonly secondTransition: PipelineOutcomeTransition;
}

export interface PipelineRunOutcomeReversalSummary {
  readonly workflowId: string;
  readonly runId: number;
  readonly state: 'pending' | 'completed';
  readonly conclusion: PipelineRunConclusion | null;
  readonly reversalCount: number;
  readonly directionChangeCount: number;
  readonly reversals: readonly PipelineRepeatedOutcomeReversal[];
}

export interface PipelineRepeatedOutcomeReversalReport {
  readonly status: 'complete' | 'incomplete';
  readonly scope: PipelineRunScope;
  readonly truncated: boolean;
  readonly reversalCount: number;
  readonly directionChangeCount: number;
  readonly reversals: readonly PipelineRepeatedOutcomeReversal[];
  readonly runs: readonly PipelineRunOutcomeReversalSummary[];
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isValidHeadSha(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
}

function isValidWorkflowId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= MAX_WORKFLOW_ID_LENGTH &&
    !unsafeCharacters(value)
  );
}

function parseScope(value: unknown): PipelineRunScope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PipelineRepeatedOutcomeReversalError('invalid_input');
  }
  const candidate = value as Record<string, unknown>;
  if (!isPositiveSafeInt(candidate.repositoryId) || !isValidHeadSha(candidate.headSha)) {
    throw new PipelineRepeatedOutcomeReversalError('invalid_input');
  }
  return Object.freeze({
    repositoryId: candidate.repositoryId,
    headSha: candidate.headSha,
  });
}

function parseAttempt(value: unknown): PipelineRunAttempt {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PipelineRepeatedOutcomeReversalError('invalid_input');
  }
  const candidate = value as Record<string, unknown>;
  if (!isPositiveSafeInt(candidate.attempt)) {
    throw new PipelineRepeatedOutcomeReversalError('invalid_input');
  }
  if (
    typeof candidate.status !== 'string' ||
    !RUN_STATUSES.has(candidate.status as PipelineRunStatus)
  ) {
    throw new PipelineRepeatedOutcomeReversalError('invalid_input');
  }
  const status = candidate.status as PipelineRunStatus;
  if (status === 'completed') {
    if (
      typeof candidate.conclusion !== 'string' ||
      !RUN_CONCLUSIONS.has(candidate.conclusion as PipelineRunConclusion)
    ) {
      throw new PipelineRepeatedOutcomeReversalError('invalid_input');
    }
    return {
      attempt: candidate.attempt,
      status,
      conclusion: candidate.conclusion as PipelineRunConclusion,
    };
  }
  if (candidate.conclusion !== null) {
    throw new PipelineRepeatedOutcomeReversalError('invalid_input');
  }
  return { attempt: candidate.attempt, status, conclusion: null };
}

function isExplicitOutcome(
  attempt: PipelineRunAttempt,
): attempt is PipelineRunAttempt & { status: 'completed'; conclusion: PipelineExplicitOutcome } {
  return (
    attempt.status === 'completed' &&
    (attempt.conclusion === 'success' || attempt.conclusion === 'failure')
  );
}

/**
 * Analyzes a normalized Actions run history projection for runs whose adjacent
 * numbered completed attempts alternate direction between failure and success.
 *
 * This offline analysis does not fetch network data, inspect logs, change final
 * run conclusions, or infer root causes or flakiness.
 */
export function analyzePipelineRepeatedOutcomeReversals(
  history: PipelineRunHistoryProjection,
): PipelineRepeatedOutcomeReversalReport {
  if (!history || typeof history !== 'object' || Array.isArray(history)) {
    throw new PipelineRepeatedOutcomeReversalError('invalid_input');
  }
  const scope = parseScope(history.scope);
  if (typeof history.truncated !== 'boolean') {
    throw new PipelineRepeatedOutcomeReversalError('invalid_input');
  }
  if (!Array.isArray(history.workflows)) {
    throw new PipelineRepeatedOutcomeReversalError('invalid_input');
  }
  if (history.workflows.length > PIPELINE_RUN_HISTORY_MAX_WORKFLOWS) {
    throw new PipelineRepeatedOutcomeReversalError('size_limit');
  }

  const seenWorkflows = new Set<string>();
  const seenRuns = new Set<number>();
  let totalAttempts = 0;

  const allReversals: PipelineRepeatedOutcomeReversal[] = [];
  const runSummaries: PipelineRunOutcomeReversalSummary[] = [];
  let totalDirectionChanges = 0;

  for (const workflow of history.workflows) {
    if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow)) {
      throw new PipelineRepeatedOutcomeReversalError('invalid_input');
    }
    if (!isValidWorkflowId(workflow.workflowId) || seenWorkflows.has(workflow.workflowId)) {
      throw new PipelineRepeatedOutcomeReversalError('invalid_input');
    }
    seenWorkflows.add(workflow.workflowId);

    if (!Array.isArray(workflow.runs)) {
      throw new PipelineRepeatedOutcomeReversalError('invalid_input');
    }

    const workflowIncomplete = history.truncated || workflow.status === 'incomplete';

    for (const run of workflow.runs) {
      if (!run || typeof run !== 'object' || Array.isArray(run)) {
        throw new PipelineRepeatedOutcomeReversalError('invalid_input');
      }
      if (
        run.workflowId !== workflow.workflowId ||
        !isPositiveSafeInt(run.runId) ||
        seenRuns.has(run.runId)
      ) {
        throw new PipelineRepeatedOutcomeReversalError('invalid_input');
      }
      seenRuns.add(run.runId);

      if (run.state !== 'pending' && run.state !== 'completed') {
        throw new PipelineRepeatedOutcomeReversalError('invalid_input');
      }
      if (run.state === 'pending' && run.conclusion !== null) {
        throw new PipelineRepeatedOutcomeReversalError('invalid_input');
      }
      if (
        run.state === 'completed' &&
        (typeof run.conclusion !== 'string' || !RUN_CONCLUSIONS.has(run.conclusion))
      ) {
        throw new PipelineRepeatedOutcomeReversalError('invalid_input');
      }

      if (!Array.isArray(run.attempts)) {
        throw new PipelineRepeatedOutcomeReversalError('invalid_input');
      }
      totalAttempts += run.attempts.length;
      if (totalAttempts > PIPELINE_RUN_HISTORY_MAX_RECORDS) {
        throw new PipelineRepeatedOutcomeReversalError('size_limit');
      }

      const seenAttempts = new Set<number>();
      const normalizedAttempts: PipelineRunAttempt[] = [];
      for (const rawAttempt of run.attempts) {
        const parsed = parseAttempt(rawAttempt);
        if (seenAttempts.has(parsed.attempt)) {
          throw new PipelineRepeatedOutcomeReversalError('invalid_input');
        }
        seenAttempts.add(parsed.attempt);
        normalizedAttempts.push(parsed);
      }
      normalizedAttempts.sort((left, right) => left.attempt - right.attempt);

      const runReversals: PipelineRepeatedOutcomeReversal[] = [];
      let directionChangeCount = 0;

      if (!workflowIncomplete) {
        let previousAttempt: { attempt: number; conclusion: PipelineExplicitOutcome } | null = null;
        let previousTransition: PipelineOutcomeTransition | null = null;

        for (const current of normalizedAttempts) {
          if (!isExplicitOutcome(current)) {
            previousAttempt = null;
            previousTransition = null;
            continue;
          }
          if (previousAttempt === null) {
            previousAttempt = { attempt: current.attempt, conclusion: current.conclusion };
            previousTransition = null;
            continue;
          }
          if (current.attempt !== previousAttempt.attempt + 1) {
            previousAttempt = { attempt: current.attempt, conclusion: current.conclusion };
            previousTransition = null;
            continue;
          }
          if (current.conclusion === previousAttempt.conclusion) {
            previousAttempt = { attempt: current.attempt, conclusion: current.conclusion };
            continue;
          }

          const transition: PipelineOutcomeTransition = Object.freeze({
            fromAttempt: previousAttempt.attempt,
            toAttempt: current.attempt,
            fromConclusion: previousAttempt.conclusion,
            toConclusion: current.conclusion,
            direction:
              previousAttempt.conclusion === 'failure'
                ? 'failure_to_success'
                : 'success_to_failure',
          });
          directionChangeCount += 1;

          if (
            previousTransition !== null &&
            previousTransition.direction !== transition.direction
          ) {
            const reversal: PipelineRepeatedOutcomeReversal = Object.freeze({
              workflowId: run.workflowId,
              runId: run.runId,
              firstTransition: previousTransition,
              secondTransition: transition,
            });
            runReversals.push(reversal);
            allReversals.push(reversal);
          }

          previousTransition = transition;
          previousAttempt = { attempt: current.attempt, conclusion: current.conclusion };
        }
      }

      totalDirectionChanges += directionChangeCount;
      runSummaries.push(
        Object.freeze({
          workflowId: run.workflowId,
          runId: run.runId,
          state: run.state,
          conclusion: run.conclusion,
          reversalCount: runReversals.length,
          directionChangeCount,
          reversals: Object.freeze(runReversals),
        }),
      );
    }
  }

  return Object.freeze({
    status: history.truncated ? 'incomplete' : 'complete',
    scope,
    truncated: history.truncated,
    reversalCount: allReversals.length,
    directionChangeCount: totalDirectionChanges,
    reversals: Object.freeze(allReversals),
    runs: Object.freeze(runSummaries),
  });
}
