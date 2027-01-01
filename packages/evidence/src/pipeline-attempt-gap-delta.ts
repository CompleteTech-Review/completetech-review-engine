import {
  PipelineRunHistoryError,
  type PipelineRunHistoryProjection,
} from './pipeline-run-history.js';
import {
  assessPipelineAttemptCoverage,
  type MissingAttemptInterval,
  type PipelineAttemptCoverageReport,
  type PipelineRunAttemptCoverage,
} from './pipeline-attempt-coverage.js';

export type PipelineAttemptRunChange = 'retained' | 'new' | 'disappeared';

export interface PipelineAttemptGapDeltaRequest {
  readonly before: PipelineRunHistoryProjection;
  readonly after: PipelineRunHistoryProjection;
}

export interface PipelineAttemptRunGapDelta {
  readonly workflowId: string;
  readonly runId: number;
  readonly change: PipelineAttemptRunChange;
  readonly beforeHighestObservedAttempt: number | null;
  readonly afterHighestObservedAttempt: number | null;
  readonly sharedObservedHorizon: number | null;
  readonly filledGaps: readonly MissingAttemptInterval[];
  readonly newlyMissingAttempts: readonly MissingAttemptInterval[];
  readonly beforeTailMissingIntervals: readonly MissingAttemptInterval[];
  readonly afterTailMissingIntervals: readonly MissingAttemptInterval[];
  readonly beforePending: boolean | null;
  readonly afterPending: boolean | null;
}

export interface PipelineAttemptGapDelta {
  readonly scope: PipelineRunHistoryProjection['scope'];
  readonly beforeStatus: PipelineRunHistoryProjection['status'];
  readonly afterStatus: PipelineRunHistoryProjection['status'];
  readonly beforeTruncated: boolean;
  readonly afterTruncated: boolean;
  readonly beforeCoverage: PipelineAttemptCoverageReport;
  readonly afterCoverage: PipelineAttemptCoverageReport;
  readonly entries: readonly PipelineAttemptRunGapDelta[];
}

function clip(interval: MissingAttemptInterval, end: number): MissingAttemptInterval | null {
  if (interval.start > end) return null;
  return Object.freeze({ start: interval.start, end: Math.min(interval.end, end) });
}

function intersect(
  intervals: readonly MissingAttemptInterval[],
  start: number,
  end: number,
): MissingAttemptInterval[] {
  const result: MissingAttemptInterval[] = [];
  for (const interval of intervals) {
    const clipped = clip(interval, end);
    if (clipped && clipped.end >= start) {
      result.push(Object.freeze({ start: Math.max(clipped.start, start), end: clipped.end }));
    }
  }
  return result;
}

function subtract(
  source: readonly MissingAttemptInterval[],
  removed: readonly MissingAttemptInterval[],
): MissingAttemptInterval[] {
  const result: MissingAttemptInterval[] = [];
  let j = 0;
  for (const interval of source) {
    let cursor = interval.start;
    while (j < removed.length && removed[j]!.end < cursor) j += 1;
    let k = j;
    while (k < removed.length && removed[k]!.start <= interval.end) {
      const cut = removed[k]!;
      if (cut.start > cursor) result.push(Object.freeze({ start: cursor, end: cut.start - 1 }));
      if (cut.end >= interval.end) {
        cursor = interval.end + 1;
        break;
      }
      cursor = Math.max(cursor, cut.end + 1);
      k += 1;
    }
    if (cursor <= interval.end) result.push(Object.freeze({ start: cursor, end: interval.end }));
  }
  return result;
}

function tailIntervals(
  coverage: PipelineRunAttemptCoverage,
  horizon: number,
): MissingAttemptInterval[] {
  return coverage.missingIntervals
    .map((interval) => {
      if (interval.end <= horizon) return null;
      return Object.freeze({ start: Math.max(interval.start, horizon + 1), end: interval.end });
    })
    .filter((interval): interval is MissingAttemptInterval => interval !== null);
}

function indexRuns(report: PipelineAttemptCoverageReport): Map<string, PipelineRunAttemptCoverage> {
  const runs = new Map<string, PipelineRunAttemptCoverage>();
  for (const workflow of report.workflows) {
    for (const run of workflow.runs) runs.set(`${workflow.workflowId}\0${run.runId}`, run);
  }
  return runs;
}

/** Compares two reads of attempt coverage for the exact same authorized scope. */
export function comparePipelineAttemptGapDelta(
  request: PipelineAttemptGapDeltaRequest,
): PipelineAttemptGapDelta {
  if (!request || typeof request !== 'object' || !request.before || !request.after) {
    throw new PipelineRunHistoryError('invalid_input');
  }
  const { before, after } = request;
  if (
    before.scope.repositoryId !== after.scope.repositoryId ||
    before.scope.headSha !== after.scope.headSha
  ) {
    throw new PipelineRunHistoryError('invalid_scope');
  }
  const beforeWorkflowIds = before.workflows.map((workflow) => workflow.workflowId).sort();
  const afterWorkflowIds = after.workflows.map((workflow) => workflow.workflowId).sort();
  if (
    beforeWorkflowIds.length !== afterWorkflowIds.length ||
    beforeWorkflowIds.some((workflowId, index) => workflowId !== afterWorkflowIds[index])
  ) {
    throw new PipelineRunHistoryError('invalid_input');
  }

  const beforeCoverage = assessPipelineAttemptCoverage(before);
  const afterCoverage = assessPipelineAttemptCoverage(after);
  const beforeRuns = indexRuns(beforeCoverage);
  const afterRuns = indexRuns(afterCoverage);
  const keys = [...new Set([...beforeRuns.keys(), ...afterRuns.keys()])].sort((a, b) => {
    const [aw, ar] = a.split('\0');
    const [bw, br] = b.split('\0');
    return aw!.localeCompare(bw!) || Number(ar) - Number(br);
  });

  const entries = keys.map((key): PipelineAttemptRunGapDelta => {
    const prior = beforeRuns.get(key);
    const current = afterRuns.get(key);
    const [workflowId, rawRunId] = key.split('\0');
    if (!prior || !current) {
      return Object.freeze({
        workflowId: workflowId!,
        runId: Number(rawRunId),
        change: prior ? 'disappeared' : 'new',
        beforeHighestObservedAttempt: prior?.highestObservedAttempt ?? null,
        afterHighestObservedAttempt: current?.highestObservedAttempt ?? null,
        sharedObservedHorizon: null,
        filledGaps: Object.freeze([]),
        newlyMissingAttempts: Object.freeze([]),
        beforeTailMissingIntervals: Object.freeze(prior ? [...prior.missingIntervals] : []),
        afterTailMissingIntervals: Object.freeze(current ? [...current.missingIntervals] : []),
        beforePending: prior ? prior.state === 'pending' : null,
        afterPending: current ? current.state === 'pending' : null,
      });
    }

    const horizon = Math.min(prior.highestObservedAttempt, current.highestObservedAttempt);
    const beforeShared = intersect(prior.missingIntervals, 1, horizon);
    const afterShared = intersect(current.missingIntervals, 1, horizon);
    return Object.freeze({
      workflowId: prior.workflowId,
      runId: prior.runId,
      change: 'retained',
      beforeHighestObservedAttempt: prior.highestObservedAttempt,
      afterHighestObservedAttempt: current.highestObservedAttempt,
      sharedObservedHorizon: horizon,
      filledGaps: Object.freeze(subtract(beforeShared, afterShared)),
      newlyMissingAttempts: Object.freeze(subtract(afterShared, beforeShared)),
      beforeTailMissingIntervals: Object.freeze(tailIntervals(prior, horizon)),
      afterTailMissingIntervals: Object.freeze(tailIntervals(current, horizon)),
      beforePending: prior.state === 'pending',
      afterPending: current.state === 'pending',
    });
  });

  return Object.freeze({
    scope: Object.freeze({ ...before.scope }),
    beforeStatus: before.status,
    afterStatus: after.status,
    beforeTruncated: before.truncated,
    afterTruncated: after.truncated,
    beforeCoverage,
    afterCoverage,
    entries: Object.freeze(entries),
  });
}
