import {
  PipelineRunHistoryError,
  type PipelineRunAttempt,
  type PipelineRunConclusion,
  type PipelineRunHistoryProjection,
  type PipelineRunHistoryStatus,
  type PipelineRunProjection,
  type PipelineRunScope,
  type PipelineWorkflowHistory,
} from './pipeline-run-history.js';

/** Inclusive range of unobserved attempt ordinals (1-indexed). */
export interface MissingAttemptInterval {
  readonly start: number;
  readonly end: number;
}

export interface PipelineRunAttemptCoverage {
  readonly workflowId: string;
  readonly runId: number;
  readonly state: 'pending' | 'completed';
  readonly conclusion: PipelineRunConclusion | null;
  readonly latestAttempt: PipelineRunAttempt;
  readonly observedAttemptCount: number;
  readonly highestObservedAttempt: number;
  readonly missingIntervals: readonly MissingAttemptInterval[];
  readonly missingAttemptCount: number;
  readonly hasAttemptGaps: boolean;
}

export interface PipelineWorkflowAttemptCoverage {
  readonly workflowId: string;
  readonly status: PipelineRunHistoryStatus;
  readonly absent: boolean;
  readonly hasPendingRun: boolean;
  readonly hasAttemptGaps: boolean;
  readonly observedAttemptCount: number;
  readonly missingAttemptCount: number;
  readonly runs: readonly PipelineRunAttemptCoverage[];
}

export interface PipelineAttemptCoverageReport {
  readonly status: PipelineRunHistoryStatus;
  readonly scope: PipelineRunScope;
  readonly truncated: boolean;
  readonly hasAbsentWorkflows: boolean;
  readonly hasPendingLatestAttempt: boolean;
  readonly hasAttemptGaps: boolean;
  readonly observedAttemptCount: number;
  readonly missingAttemptCount: number;
  readonly workflows: readonly PipelineWorkflowAttemptCoverage[];
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function addSafeCount(left: number, right: number): number {
  if (!Number.isSafeInteger(left) || !Number.isSafeInteger(right) || left < 0 || right < 0) {
    throw new PipelineRunHistoryError('invalid_input');
  }
  if (right > Number.MAX_SAFE_INTEGER - left) {
    throw new PipelineRunHistoryError('size_limit');
  }
  return left + right;
}

function computeMissingIntervals(attempts: readonly PipelineRunAttempt[]): {
  readonly highestObservedAttempt: number;
  readonly missingIntervals: readonly MissingAttemptInterval[];
  readonly missingAttemptCount: number;
} {
  if (!Array.isArray(attempts) || attempts.length === 0) {
    throw new PipelineRunHistoryError('invalid_input');
  }

  const ordinals: number[] = [];
  for (const entry of attempts) {
    if (!entry || typeof entry !== 'object' || !isPositiveSafeInt(entry.attempt)) {
      throw new PipelineRunHistoryError('invalid_input');
    }
    ordinals.push(entry.attempt);
  }
  ordinals.sort((left, right) => left - right);

  const missingIntervals: MissingAttemptInterval[] = [];
  let expectedNext = 1;
  let missingAttemptCount = 0;
  let previous = 0;

  for (const ordinal of ordinals) {
    if (ordinal === previous) {
      throw new PipelineRunHistoryError('conflicting_duplicate');
    }
    if (ordinal > expectedNext) {
      const start = expectedNext;
      const end = ordinal - 1;
      missingIntervals.push(Object.freeze({ start, end }));
      missingAttemptCount = addSafeCount(missingAttemptCount, end - start + 1);
    }
    previous = ordinal;
    if (ordinal < Number.MAX_SAFE_INTEGER) {
      expectedNext = ordinal + 1;
    }
  }

  return {
    highestObservedAttempt: previous,
    missingIntervals: Object.freeze(missingIntervals),
    missingAttemptCount,
  };
}

function assessRunCoverage(run: PipelineRunProjection): PipelineRunAttemptCoverage {
  if (!run || typeof run !== 'object' || !isPositiveSafeInt(run.runId)) {
    throw new PipelineRunHistoryError('invalid_input');
  }
  const { highestObservedAttempt, missingIntervals, missingAttemptCount } = computeMissingIntervals(
    run.attempts,
  );
  const latestAttempt = Object.freeze({ ...run.latestAttempt });

  return Object.freeze({
    workflowId: run.workflowId,
    runId: run.runId,
    state: run.state,
    conclusion: run.conclusion,
    latestAttempt,
    observedAttemptCount: run.attempts.length,
    highestObservedAttempt,
    missingIntervals,
    missingAttemptCount,
    hasAttemptGaps: missingIntervals.length > 0,
  });
}

function assessWorkflowCoverage(
  workflow: PipelineWorkflowHistory,
): PipelineWorkflowAttemptCoverage {
  if (!workflow || typeof workflow !== 'object' || !Array.isArray(workflow.runs)) {
    throw new PipelineRunHistoryError('invalid_input');
  }

  const runs = Object.freeze(workflow.runs.map(assessRunCoverage));
  let observedAttemptCount = 0;
  let missingAttemptCount = 0;
  let hasPendingRun = false;
  let hasAttemptGaps = false;

  for (const run of runs) {
    observedAttemptCount = addSafeCount(observedAttemptCount, run.observedAttemptCount);
    missingAttemptCount = addSafeCount(missingAttemptCount, run.missingAttemptCount);
    if (run.state === 'pending') {
      hasPendingRun = true;
    }
    if (run.hasAttemptGaps) {
      hasAttemptGaps = true;
    }
  }

  return Object.freeze({
    workflowId: workflow.workflowId,
    status: workflow.status,
    absent: runs.length === 0,
    hasPendingRun,
    hasAttemptGaps,
    observedAttemptCount,
    missingAttemptCount,
    runs,
  });
}

/**
 * Computes observed attempt counts and missing ordinal intervals per workflow and run
 * from a real {@link PipelineRunHistoryProjection}.
 *
 * Missing attempts never receive synthesized outcomes, and existing latest conclusions,
 * pending states, absent workflows, and truncation remain visible independently.
 */
export function assessPipelineAttemptCoverage(
  projection: PipelineRunHistoryProjection,
): PipelineAttemptCoverageReport {
  if (
    !projection ||
    typeof projection !== 'object' ||
    Array.isArray(projection) ||
    !Array.isArray(projection.workflows) ||
    typeof projection.truncated !== 'boolean'
  ) {
    throw new PipelineRunHistoryError('invalid_input');
  }

  const workflows = Object.freeze(projection.workflows.map(assessWorkflowCoverage));
  let observedAttemptCount = 0;
  let missingAttemptCount = 0;
  let hasAbsentWorkflows = false;
  let hasPendingLatestAttempt = false;
  let hasAttemptGaps = false;

  for (const workflow of workflows) {
    observedAttemptCount = addSafeCount(observedAttemptCount, workflow.observedAttemptCount);
    missingAttemptCount = addSafeCount(missingAttemptCount, workflow.missingAttemptCount);
    if (workflow.absent) {
      hasAbsentWorkflows = true;
    }
    if (workflow.hasPendingRun) {
      hasPendingLatestAttempt = true;
    }
    if (workflow.hasAttemptGaps) {
      hasAttemptGaps = true;
    }
  }

  return Object.freeze({
    status: projection.status,
    scope: Object.freeze({ ...projection.scope }),
    truncated: projection.truncated,
    hasAbsentWorkflows,
    hasPendingLatestAttempt,
    hasAttemptGaps,
    observedAttemptCount,
    missingAttemptCount,
    workflows,
  });
}
