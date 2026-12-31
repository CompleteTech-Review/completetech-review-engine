import {
  PIPELINE_RUN_HISTORY_MAX_RECORDS,
  PIPELINE_RUN_HISTORY_MAX_WORKFLOWS,
  PipelineRunHistoryError,
  type PipelineRunAttempt,
  type PipelineRunConclusion,
  type PipelineRunHistoryProjection,
  type PipelineRunHistoryStatus,
  type PipelineRunScope,
  type PipelineRunStatus,
} from './pipeline-run-history.js';
import { unsafeCharacters } from './sarif.js';

const MAX_WORKFLOW_ID_LENGTH = 256;

const HISTORY_STATUSES = new Set<PipelineRunHistoryStatus>([
  'missing',
  'incomplete',
  'pending',
  'completed',
]);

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

export type PipelineAttemptGapRunStatus =
  'contiguous' | 'gap_observed' | 'truncated' | 'truncated_with_gaps';

export type PipelineAttemptGapStatus = 'no_runs' | PipelineAttemptGapRunStatus;

export interface PipelineAttemptGapRange {
  readonly startAttempt: number;
  readonly endAttempt: number;
  readonly missingCount: number;
}

export interface PipelineRunAttemptGapSummary {
  readonly workflowId: string;
  readonly runId: number;
  readonly latestState: 'pending' | 'completed';
  readonly latestConclusion: PipelineRunConclusion | null;
  readonly latestAttempt: PipelineRunAttempt;
  readonly observedAttempts: readonly PipelineRunAttempt[];
  readonly observedAttemptCount: number;
  readonly firstObservedAttempt: number;
  readonly lastObservedAttempt: number;
  readonly leadingGap: PipelineAttemptGapRange | null;
  readonly interiorGaps: readonly PipelineAttemptGapRange[];
  readonly missingAttemptCount: number;
  readonly truncated: boolean;
  readonly status: PipelineAttemptGapRunStatus;
}

export interface PipelineWorkflowAttemptGapSummary {
  readonly workflowId: string;
  readonly projectionStatus: PipelineRunHistoryStatus;
  readonly status: PipelineAttemptGapStatus;
  readonly runs: readonly PipelineRunAttemptGapSummary[];
  readonly observedAttemptCount: number;
  readonly runsWithGapsCount: number;
  readonly gapRangeCount: number;
}

export interface PipelineAttemptGapReport {
  readonly scope: PipelineRunScope;
  readonly projectionStatus: PipelineRunHistoryStatus;
  readonly truncated: boolean;
  readonly status: PipelineAttemptGapStatus;
  readonly workflows: readonly PipelineWorkflowAttemptGapSummary[];
  readonly observedRunCount: number;
  readonly observedAttemptCount: number;
  readonly runsWithGapsCount: number;
  readonly totalGapRangeCount: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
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
  if (!isPlainObject(value)) {
    throw new PipelineRunHistoryError('invalid_scope');
  }
  if (!isPositiveSafeInt(value.repositoryId) || !isValidHeadSha(value.headSha)) {
    throw new PipelineRunHistoryError('invalid_scope');
  }
  return Object.freeze({
    repositoryId: value.repositoryId,
    headSha: value.headSha,
  });
}

function parseHistoryStatus(value: unknown): PipelineRunHistoryStatus {
  if (typeof value !== 'string' || !HISTORY_STATUSES.has(value as PipelineRunHistoryStatus)) {
    throw new PipelineRunHistoryError('invalid_input');
  }
  return value as PipelineRunHistoryStatus;
}

function parseAttempt(value: unknown): PipelineRunAttempt {
  if (!isPlainObject(value) || !isPositiveSafeInt(value.attempt)) {
    throw new PipelineRunHistoryError('invalid_input');
  }
  if (typeof value.status !== 'string' || !RUN_STATUSES.has(value.status as PipelineRunStatus)) {
    throw new PipelineRunHistoryError('invalid_input');
  }
  const status = value.status as PipelineRunStatus;
  if (status === 'completed') {
    if (
      typeof value.conclusion !== 'string' ||
      !RUN_CONCLUSIONS.has(value.conclusion as PipelineRunConclusion)
    ) {
      throw new PipelineRunHistoryError('invalid_input');
    }
    return Object.freeze({
      attempt: value.attempt,
      status,
      conclusion: value.conclusion as PipelineRunConclusion,
    });
  }
  if (value.conclusion !== null) {
    throw new PipelineRunHistoryError('invalid_input');
  }
  return Object.freeze({
    attempt: value.attempt,
    status,
    conclusion: null,
  });
}

function makeGapRange(startAttempt: number, endAttempt: number): PipelineAttemptGapRange {
  return Object.freeze({
    startAttempt,
    endAttempt,
    missingCount: endAttempt - startAttempt + 1,
  });
}

function classifyGapStatus(
  hasRuns: boolean,
  truncated: boolean,
  hasGap: boolean,
): PipelineAttemptGapStatus {
  if (!hasRuns) {
    return truncated ? 'truncated' : 'no_runs';
  }
  if (truncated) {
    return hasGap ? 'truncated_with_gaps' : 'truncated';
  }
  return hasGap ? 'gap_observed' : 'contiguous';
}

function classifyRunGapStatus(truncated: boolean, hasGap: boolean): PipelineAttemptGapRunStatus {
  if (truncated) {
    return hasGap ? 'truncated_with_gaps' : 'truncated';
  }
  return hasGap ? 'gap_observed' : 'contiguous';
}

/**
 * Checks a normalized Actions run history projection for missing attempt numbers.
 *
 * Work is strictly bounded by observed rows (O(k log k) per run for sorting and
 * O(k) for compacting adjacent gap ranges). Huge sparse attempt ordinals never
 * iterate over missing integers.
 *
 * This internal check distinguishes truncated inventories from observed gaps,
 * preserves each run's original latest state and conclusion separately, and does
 * not infer failure or recovery from missing attempt rows. It performs no network
 * fetches, raw-log reads, or publication.
 */
export function checkPipelineAttemptGaps(
  projection: PipelineRunHistoryProjection,
): PipelineAttemptGapReport {
  if (!isPlainObject(projection)) {
    throw new PipelineRunHistoryError('invalid_input');
  }

  const scope = parseScope(projection.scope);
  const projectionStatus = parseHistoryStatus(projection.status);
  if (typeof projection.truncated !== 'boolean') {
    throw new PipelineRunHistoryError('invalid_input');
  }
  const truncated = projection.truncated;

  if (!Array.isArray(projection.workflows)) {
    throw new PipelineRunHistoryError('invalid_input');
  }
  if (projection.workflows.length > PIPELINE_RUN_HISTORY_MAX_WORKFLOWS) {
    throw new PipelineRunHistoryError('size_limit');
  }

  const seenWorkflows = new Set<string>();
  const seenRuns = new Set<number>();
  let totalObservedRuns = 0;
  let totalObservedAttempts = 0;
  let totalRunsWithGaps = 0;
  let totalGapRangeCount = 0;

  const workflowSummaries: PipelineWorkflowAttemptGapSummary[] = [];

  for (const rawWorkflow of projection.workflows) {
    if (!isPlainObject(rawWorkflow) || !isValidWorkflowId(rawWorkflow.workflowId)) {
      throw new PipelineRunHistoryError('invalid_input');
    }
    const workflowId = rawWorkflow.workflowId;
    if (seenWorkflows.has(workflowId)) {
      throw new PipelineRunHistoryError('invalid_input');
    }
    seenWorkflows.add(workflowId);

    const workflowProjectionStatus = parseHistoryStatus(rawWorkflow.status);
    if (!Array.isArray(rawWorkflow.runs)) {
      throw new PipelineRunHistoryError('invalid_input');
    }

    let workflowObservedAttempts = 0;
    let workflowRunsWithGaps = 0;
    let workflowGapRangeCount = 0;
    const runSummaries: PipelineRunAttemptGapSummary[] = [];

    for (const rawRun of rawWorkflow.runs) {
      if (
        !isPlainObject(rawRun) ||
        rawRun.workflowId !== workflowId ||
        !isPositiveSafeInt(rawRun.runId) ||
        !Array.isArray(rawRun.attempts) ||
        rawRun.attempts.length === 0
      ) {
        throw new PipelineRunHistoryError('invalid_input');
      }
      if (seenRuns.has(rawRun.runId)) {
        throw new PipelineRunHistoryError('invalid_input');
      }
      seenRuns.add(rawRun.runId);

      const remainingCapacity = PIPELINE_RUN_HISTORY_MAX_RECORDS - totalObservedAttempts;
      if (rawRun.attempts.length > remainingCapacity) {
        throw new PipelineRunHistoryError('size_limit');
      }

      const observedAttempts = rawRun.attempts.map(parseAttempt);
      observedAttempts.sort((left, right) => left.attempt - right.attempt);

      const latestAttempt = observedAttempts[observedAttempts.length - 1]!;
      const declaredLatest = parseAttempt(rawRun.latestAttempt);
      if (
        declaredLatest.attempt !== latestAttempt.attempt ||
        declaredLatest.status !== latestAttempt.status ||
        declaredLatest.conclusion !== latestAttempt.conclusion
      ) {
        throw new PipelineRunHistoryError('invalid_input');
      }

      const expectedState: 'pending' | 'completed' =
        latestAttempt.status === 'completed' ? 'completed' : 'pending';
      const expectedConclusion = expectedState === 'completed' ? latestAttempt.conclusion : null;
      if (rawRun.state !== expectedState || rawRun.conclusion !== expectedConclusion) {
        throw new PipelineRunHistoryError('invalid_input');
      }

      const firstObservedAttempt = observedAttempts[0]!.attempt;
      const lastObservedAttempt = latestAttempt.attempt;
      const leadingGap =
        firstObservedAttempt > 1 ? makeGapRange(1, firstObservedAttempt - 1) : null;

      const interiorGaps: PipelineAttemptGapRange[] = [];
      for (let index = 1; index < observedAttempts.length; index += 1) {
        const previousAttempt = observedAttempts[index - 1]!.attempt;
        const currentAttempt = observedAttempts[index]!.attempt;
        if (currentAttempt === previousAttempt) {
          throw new PipelineRunHistoryError('invalid_input');
        }
        if (currentAttempt - previousAttempt > 1) {
          interiorGaps.push(makeGapRange(previousAttempt + 1, currentAttempt - 1));
        }
      }

      const runGapRangeCount = (leadingGap === null ? 0 : 1) + interiorGaps.length;
      const hasGap = runGapRangeCount > 0;
      const missingAttemptCount = lastObservedAttempt - observedAttempts.length;

      totalObservedRuns += 1;
      totalObservedAttempts += observedAttempts.length;
      workflowObservedAttempts += observedAttempts.length;
      if (hasGap) {
        totalRunsWithGaps += 1;
        workflowRunsWithGaps += 1;
        totalGapRangeCount += runGapRangeCount;
        workflowGapRangeCount += runGapRangeCount;
      }

      runSummaries.push(
        Object.freeze({
          workflowId,
          runId: rawRun.runId,
          latestState: expectedState,
          latestConclusion: expectedConclusion,
          latestAttempt,
          observedAttempts: Object.freeze(observedAttempts),
          observedAttemptCount: observedAttempts.length,
          firstObservedAttempt,
          lastObservedAttempt,
          leadingGap,
          interiorGaps: Object.freeze(interiorGaps),
          missingAttemptCount,
          truncated,
          status: classifyRunGapStatus(truncated, hasGap),
        }),
      );
    }

    runSummaries.sort((left, right) => left.runId - right.runId);
    workflowSummaries.push(
      Object.freeze({
        workflowId,
        projectionStatus: workflowProjectionStatus,
        status: classifyGapStatus(runSummaries.length > 0, truncated, workflowRunsWithGaps > 0),
        runs: Object.freeze(runSummaries),
        observedAttemptCount: workflowObservedAttempts,
        runsWithGapsCount: workflowRunsWithGaps,
        gapRangeCount: workflowGapRangeCount,
      }),
    );
  }

  workflowSummaries.sort((left, right) => left.workflowId.localeCompare(right.workflowId));

  return Object.freeze({
    scope,
    projectionStatus,
    truncated,
    status: classifyGapStatus(totalObservedRuns > 0, truncated, totalRunsWithGaps > 0),
    workflows: Object.freeze(workflowSummaries),
    observedRunCount: totalObservedRuns,
    observedAttemptCount: totalObservedAttempts,
    runsWithGapsCount: totalRunsWithGaps,
    totalGapRangeCount,
  });
}
