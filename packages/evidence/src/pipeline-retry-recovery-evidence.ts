import {
  assessPipelineAttemptCoverage,
  type MissingAttemptInterval,
  type PipelineRunAttemptCoverage,
  type PipelineWorkflowAttemptCoverage,
} from './pipeline-attempt-coverage.js';
import {
  projectPipelineRunHistory,
  type PipelineRunAttempt,
  type PipelineRunConclusion,
  type PipelineRunHistoryRequest,
  type PipelineRunHistoryStatus,
  type PipelineRunProjection,
  type PipelineRunScope,
  type PipelineWorkflowHistory,
} from './pipeline-run-history.js';

const FAILURE_CONCLUSIONS: ReadonlySet<PipelineRunConclusion> = new Set<PipelineRunConclusion>([
  'failure',
  'timed_out',
  'startup_failure',
]);

export type PipelineRetryRecoveryKind =
  | 'immediate_recovery'
  | 'recovery_after_missing_history'
  | 'recovery_after_non_failure'
  | 'pending'
  | 'truncated'
  | 'failing_latest'
  | 'non_failure_latest'
  | 'no_prior_failure';

export interface PipelineRunRetryRecoveryEvidence {
  readonly workflowId: string;
  readonly runId: number;
  readonly state: 'pending' | 'completed';
  readonly conclusion: PipelineRunConclusion | null;
  readonly latestAttempt: PipelineRunAttempt;
  readonly observedAttemptNumbers: readonly number[];
  readonly observedAttemptCount: number;
  readonly highestObservedAttempt: number;
  readonly missingIntervals: readonly MissingAttemptInterval[];
  readonly missingAttemptCount: number;
  readonly hasAttemptGaps: boolean;
  readonly earlierFailedAttemptNumbers: readonly number[];
  readonly earlierFailedAttempts: readonly PipelineRunAttempt[];
  readonly hasEarlierFailure: boolean;
  readonly confirmedRecovery: boolean;
  readonly recoveryKind: PipelineRetryRecoveryKind;
  readonly lastFailedAttemptNumber: number | null;
  readonly recoveryAttemptNumber: number | null;
  readonly interveningNonFailureAttemptNumbers: readonly number[];
  readonly missingIntervalsBetween: readonly MissingAttemptInterval[];
  readonly hasMissingHistoryBetween: boolean;
}

export interface PipelineWorkflowRetryRecoveryEvidence {
  readonly workflowId: string;
  readonly status: PipelineRunHistoryStatus;
  readonly absent: boolean;
  readonly hasPendingRun: boolean;
  readonly hasAttemptGaps: boolean;
  readonly hasConfirmedRecovery: boolean;
  readonly immediateRecoveryRunCount: number;
  readonly missingHistoryRecoveryRunCount: number;
  readonly nonFailureInterveningRecoveryRunCount: number;
  readonly observedAttemptCount: number;
  readonly missingAttemptCount: number;
  readonly confirmedRecoveryRuns: readonly PipelineRunRetryRecoveryEvidence[];
  readonly runs: readonly PipelineRunRetryRecoveryEvidence[];
}

export interface PipelineRetryRecoveryEvidenceReport {
  readonly status: PipelineRunHistoryStatus;
  readonly scope: PipelineRunScope;
  readonly truncated: boolean;
  readonly hasAbsentWorkflows: boolean;
  readonly hasPendingLatestAttempt: boolean;
  readonly hasAttemptGaps: boolean;
  readonly hasConfirmedRecovery: boolean;
  readonly maskedWorkflowIds: readonly string[];
  readonly observedAttemptCount: number;
  readonly missingAttemptCount: number;
  readonly deduplicatedCount: number;
  readonly ignoredOtherHeadCount: number;
  readonly ignoredUnrelatedWorkflowCount: number;
  readonly workflows: readonly PipelineWorkflowRetryRecoveryEvidence[];
}

function isFailureAttempt(attempt: PipelineRunAttempt): boolean {
  return (
    attempt.status === 'completed' &&
    attempt.conclusion !== null &&
    FAILURE_CONCLUSIONS.has(attempt.conclusion)
  );
}

function intersectMissingIntervals(
  missingIntervals: readonly MissingAttemptInterval[],
  afterAttempt: number,
  beforeAttempt: number,
): readonly MissingAttemptInterval[] {
  if (afterAttempt === Number.MAX_SAFE_INTEGER || beforeAttempt - afterAttempt <= 1) {
    return Object.freeze([]);
  }
  const rangeStart = afterAttempt + 1;
  const rangeEnd = beforeAttempt - 1;
  const result: MissingAttemptInterval[] = [];
  for (const interval of missingIntervals) {
    if (interval.end < rangeStart) {
      continue;
    }
    if (interval.start > rangeEnd) {
      break;
    }
    const start = Math.max(interval.start, rangeStart);
    const end = Math.min(interval.end, rangeEnd);
    result.push(Object.freeze({ start, end }));
  }
  return Object.freeze(result);
}

function assessRunRecovery(
  run: PipelineRunProjection,
  coverage: PipelineRunAttemptCoverage,
  truncated: boolean,
): PipelineRunRetryRecoveryEvidence {
  const observedAttemptNumbers = Object.freeze(run.attempts.map((attempt) => attempt.attempt));
  const earlierAttempts = run.attempts.filter(
    (attempt) => attempt.attempt < run.latestAttempt.attempt,
  );
  const earlierFailedAttempts = Object.freeze(
    earlierAttempts.filter(isFailureAttempt).map((attempt) => Object.freeze({ ...attempt })),
  );
  const earlierFailedAttemptNumbers = Object.freeze(
    earlierFailedAttempts.map((attempt) => attempt.attempt),
  );
  const hasEarlierFailure = earlierFailedAttempts.length > 0;
  const lastFailedAttemptNumber = hasEarlierFailure
    ? earlierFailedAttempts[earlierFailedAttempts.length - 1]!.attempt
    : null;

  let confirmedRecovery = false;
  let recoveryKind: PipelineRetryRecoveryKind;
  let recoveryAttemptNumber: number | null = null;
  let interveningNonFailureAttemptNumbers: readonly number[] = Object.freeze([]);
  let missingIntervalsBetween: readonly MissingAttemptInterval[] = Object.freeze([]);
  let hasMissingHistoryBetween = false;

  if (run.state === 'pending') {
    recoveryKind = 'pending';
  } else if (truncated) {
    recoveryKind = 'truncated';
  } else if (run.conclusion === 'success') {
    if (!hasEarlierFailure || lastFailedAttemptNumber === null) {
      recoveryKind = 'no_prior_failure';
    } else {
      confirmedRecovery = true;
      recoveryAttemptNumber = run.latestAttempt.attempt;
      missingIntervalsBetween = intersectMissingIntervals(
        coverage.missingIntervals,
        lastFailedAttemptNumber,
        run.latestAttempt.attempt,
      );
      hasMissingHistoryBetween = missingIntervalsBetween.length > 0;
      interveningNonFailureAttemptNumbers = Object.freeze(
        earlierAttempts
          .filter((attempt) => attempt.attempt > lastFailedAttemptNumber)
          .map((attempt) => attempt.attempt),
      );

      if (hasMissingHistoryBetween) {
        recoveryKind = 'recovery_after_missing_history';
      } else if (interveningNonFailureAttemptNumbers.length > 0) {
        recoveryKind = 'recovery_after_non_failure';
      } else {
        recoveryKind = 'immediate_recovery';
      }
    }
  } else if (isFailureAttempt(run.latestAttempt)) {
    recoveryKind = 'failing_latest';
  } else {
    recoveryKind = 'non_failure_latest';
  }

  return Object.freeze({
    workflowId: run.workflowId,
    runId: run.runId,
    state: run.state,
    conclusion: run.conclusion,
    latestAttempt: Object.freeze({ ...run.latestAttempt }),
    observedAttemptNumbers,
    observedAttemptCount: coverage.observedAttemptCount,
    highestObservedAttempt: coverage.highestObservedAttempt,
    missingIntervals: coverage.missingIntervals,
    missingAttemptCount: coverage.missingAttemptCount,
    hasAttemptGaps: coverage.hasAttemptGaps,
    earlierFailedAttemptNumbers,
    earlierFailedAttempts,
    hasEarlierFailure,
    confirmedRecovery,
    recoveryKind,
    lastFailedAttemptNumber,
    recoveryAttemptNumber,
    interveningNonFailureAttemptNumbers,
    missingIntervalsBetween,
    hasMissingHistoryBetween,
  });
}

function assessWorkflowRecovery(
  workflow: PipelineWorkflowHistory,
  coverage: PipelineWorkflowAttemptCoverage,
  truncated: boolean,
): PipelineWorkflowRetryRecoveryEvidence {
  const runs = Object.freeze(
    workflow.runs.map((run, index) => assessRunRecovery(run, coverage.runs[index]!, truncated)),
  );
  const confirmedRecoveryRuns = Object.freeze(runs.filter((run) => run.confirmedRecovery));

  let immediateRecoveryRunCount = 0;
  let missingHistoryRecoveryRunCount = 0;
  let nonFailureInterveningRecoveryRunCount = 0;

  for (const run of confirmedRecoveryRuns) {
    if (run.recoveryKind === 'immediate_recovery') {
      immediateRecoveryRunCount += 1;
    } else if (run.recoveryKind === 'recovery_after_missing_history') {
      missingHistoryRecoveryRunCount += 1;
    } else if (run.recoveryKind === 'recovery_after_non_failure') {
      nonFailureInterveningRecoveryRunCount += 1;
    }
  }

  return Object.freeze({
    workflowId: workflow.workflowId,
    status: workflow.status,
    absent: coverage.absent,
    hasPendingRun: coverage.hasPendingRun,
    hasAttemptGaps: coverage.hasAttemptGaps,
    hasConfirmedRecovery: confirmedRecoveryRuns.length > 0,
    immediateRecoveryRunCount,
    missingHistoryRecoveryRunCount,
    nonFailureInterveningRecoveryRunCount,
    observedAttemptCount: coverage.observedAttemptCount,
    missingAttemptCount: coverage.missingAttemptCount,
    confirmedRecoveryRuns,
    runs,
  });
}

/**
 * Identifies workflows and runs whose latest successful attempt masks an earlier failed
 * attempt in the same run by composing {@link projectPipelineRunHistory} with
 * {@link assessPipelineAttemptCoverage}.
 *
 * Uses the existing failure conclusion set (`failure`, `timed_out`, `startup_failure`),
 * keeps pending latest attempts, truncated inventories, and non-failure outcomes separate
 * from confirmed recovery, and never alters workflow conclusions, infers root causes, or
 * reads live Actions data.
 */
export function assessPipelineRetryRecoveryEvidence(
  request: PipelineRunHistoryRequest,
): PipelineRetryRecoveryEvidenceReport {
  const projection = projectPipelineRunHistory(request);
  const coverage = assessPipelineAttemptCoverage(projection);

  const workflows = Object.freeze(
    projection.workflows.map((workflow, index) =>
      assessWorkflowRecovery(workflow, coverage.workflows[index]!, projection.truncated),
    ),
  );
  const maskedWorkflowIds = Object.freeze(
    workflows.filter((workflow) => workflow.hasConfirmedRecovery).map((w) => w.workflowId),
  );

  return Object.freeze({
    status: projection.status,
    scope: coverage.scope,
    truncated: projection.truncated,
    hasAbsentWorkflows: coverage.hasAbsentWorkflows,
    hasPendingLatestAttempt: coverage.hasPendingLatestAttempt,
    hasAttemptGaps: coverage.hasAttemptGaps,
    hasConfirmedRecovery: maskedWorkflowIds.length > 0,
    maskedWorkflowIds,
    observedAttemptCount: coverage.observedAttemptCount,
    missingAttemptCount: coverage.missingAttemptCount,
    deduplicatedCount: projection.deduplicatedCount,
    ignoredOtherHeadCount: projection.ignoredOtherHeadCount,
    ignoredUnrelatedWorkflowCount: projection.ignoredUnrelatedWorkflowCount,
    workflows,
  });
}
