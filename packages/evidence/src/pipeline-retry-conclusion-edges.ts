import {
  assessPipelineAttemptCoverage,
  type MissingAttemptInterval,
  type PipelineRunAttemptCoverage,
  type PipelineWorkflowAttemptCoverage,
} from './pipeline-attempt-coverage.js';
import {
  PIPELINE_RUN_HISTORY_MAX_RECORDS,
  PIPELINE_RUN_HISTORY_MAX_WORKFLOWS,
  PipelineRunHistoryError,
  projectPipelineRunHistory,
  type PipelineRunAttempt,
  type PipelineRunConclusion,
  type PipelineRunHistoryRecord,
  type PipelineRunHistoryRequest,
  type PipelineRunHistoryStatus,
  type PipelineRunProjection,
  type PipelineRunScope,
  type PipelineRunStatus,
  type PipelineWorkflowHistory,
} from './pipeline-run-history.js';

export const PIPELINE_RETRY_CONCLUSION_EDGES_VERSION = '1.0.0';
export const PIPELINE_RETRY_CONCLUSION_EDGES_MAX_WORKFLOWS = PIPELINE_RUN_HISTORY_MAX_WORKFLOWS;
export const PIPELINE_RETRY_CONCLUSION_EDGES_MAX_RECORDS_PER_SIDE =
  PIPELINE_RUN_HISTORY_MAX_RECORDS;
export const PIPELINE_RETRY_CONCLUSION_EDGES_MAX_TOTAL_RECORDS =
  PIPELINE_RUN_HISTORY_MAX_RECORDS * 2;

const CANONICAL_CONCLUSIONS: readonly PipelineRunConclusion[] = Object.freeze([
  'action_required',
  'cancelled',
  'failure',
  'neutral',
  'skipped',
  'stale',
  'startup_failure',
  'success',
  'timed_out',
]);

export interface PipelineRetryConclusionEdgeProvenance {
  readonly moduleVersion: typeof PIPELINE_RETRY_CONCLUSION_EDGES_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly evidenceCeiling: 'static_tool';
  readonly source: 'supplied_run_history';
  readonly executesActions: false;
  readonly infersCauses: false;
}

const STATIC_TOOL_PROVENANCE: PipelineRetryConclusionEdgeProvenance = Object.freeze({
  moduleVersion: PIPELINE_RETRY_CONCLUSION_EDGES_VERSION,
  evidenceLevel: 'static_tool',
  evidenceCeiling: 'static_tool',
  source: 'supplied_run_history',
  executesActions: false,
  infersCauses: false,
});

/** One immediately adjacent completed conclusion transition within a single run. */
export interface PipelineRetryConclusionEdgeWitness {
  readonly workflowId: string;
  readonly runId: number;
  readonly fromAttempt: number;
  readonly toAttempt: number;
  readonly fromConclusion: PipelineRunConclusion;
  readonly toConclusion: PipelineRunConclusion;
}

/** Observed adjacent completed conclusion transitions grouped by workflow and ordered pair. */
export interface PipelineRetryConclusionEdgeGroup {
  readonly workflowId: string;
  readonly fromConclusion: PipelineRunConclusion;
  readonly toConclusion: PipelineRunConclusion;
  readonly count: number;
  readonly witnesses: readonly PipelineRetryConclusionEdgeWitness[];
}

/** Adjacency lost between two consecutive observed attempts because at least one is not completed. */
export interface PipelinePendingAdjacencyLoss {
  readonly kind: 'pending_attempt';
  readonly workflowId: string;
  readonly runId: number;
  readonly fromAttempt: number;
  readonly toAttempt: number;
  readonly fromStatus: PipelineRunStatus;
  readonly fromConclusion: PipelineRunConclusion | null;
  readonly toStatus: PipelineRunStatus;
  readonly toConclusion: PipelineRunConclusion | null;
}

/** Adjacency lost because one or more attempt ordinals were not observed in supplied history. */
export interface PipelineMissingOrdinalAdjacencyLoss {
  readonly kind: 'missing_ordinals';
  readonly gapKind: 'prefix' | 'interior';
  readonly workflowId: string;
  readonly runId: number;
  readonly missingInterval: MissingAttemptInterval;
  readonly missingAttemptCount: number;
  readonly lostAdjacentPairCount: number;
  readonly precedingAttempt: number | null;
  readonly precedingStatus: PipelineRunStatus | null;
  readonly precedingConclusion: PipelineRunConclusion | null;
  readonly followingAttempt: number;
  readonly followingStatus: PipelineRunStatus;
  readonly followingConclusion: PipelineRunConclusion | null;
}

export interface PipelineRunRetryConclusionEdges {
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
  readonly edges: readonly PipelineRetryConclusionEdgeWitness[];
  readonly pendingAdjacencyLosses: readonly PipelinePendingAdjacencyLoss[];
  readonly missingOrdinalAdjacencyLosses: readonly PipelineMissingOrdinalAdjacencyLoss[];
}

export interface PipelineWorkflowRetryConclusionEdges {
  readonly workflowId: string;
  readonly status: PipelineRunHistoryStatus;
  readonly absent: boolean;
  readonly hasPendingRun: boolean;
  readonly hasAttemptGaps: boolean;
  readonly hasPendingAdjacencyLoss: boolean;
  readonly hasMissingOrdinalAdjacencyLoss: boolean;
  readonly runCount: number;
  readonly completedRunCount: number;
  readonly pendingRunCount: number;
  readonly observedAttemptCount: number;
  readonly missingAttemptCount: number;
  readonly finalConclusionCounts: Readonly<Partial<Record<PipelineRunConclusion, number>>>;
  readonly edgeGroups: readonly PipelineRetryConclusionEdgeGroup[];
  readonly pendingAdjacencyLosses: readonly PipelinePendingAdjacencyLoss[];
  readonly missingOrdinalAdjacencyLosses: readonly PipelineMissingOrdinalAdjacencyLoss[];
  readonly runs: readonly PipelineRunRetryConclusionEdges[];
}

export interface PipelineRetryConclusionEdgeProjection {
  readonly provenance: PipelineRetryConclusionEdgeProvenance;
  readonly bounds: {
    readonly maxWorkflows: number;
    readonly maxRecords: number;
  };
  readonly status: PipelineRunHistoryStatus;
  readonly scope: PipelineRunScope;
  readonly truncated: boolean;
  readonly hasAbsentWorkflows: boolean;
  readonly hasPendingLatestAttempt: boolean;
  readonly hasAttemptGaps: boolean;
  readonly hasPendingAdjacencyLoss: boolean;
  readonly hasMissingOrdinalAdjacencyLoss: boolean;
  readonly observedAttemptCount: number;
  readonly missingAttemptCount: number;
  readonly deduplicatedCount: number;
  readonly ignoredOtherHeadCount: number;
  readonly ignoredUnrelatedWorkflowCount: number;
  readonly edgeGroups: readonly PipelineRetryConclusionEdgeGroup[];
  readonly pendingAdjacencyLosses: readonly PipelinePendingAdjacencyLoss[];
  readonly missingOrdinalAdjacencyLosses: readonly PipelineMissingOrdinalAdjacencyLoss[];
  readonly workflows: readonly PipelineWorkflowRetryConclusionEdges[];
}

export interface PipelineRetryConclusionEdgeSideInput {
  readonly scope: PipelineRunScope;
  readonly records: readonly PipelineRunHistoryRecord[];
  readonly truncated?: boolean;
}

export interface PipelineRetryConclusionEdgeComparisonRequest {
  readonly workflowIds: readonly string[];
  readonly baseline: PipelineRetryConclusionEdgeSideInput;
  readonly current: PipelineRetryConclusionEdgeSideInput;
}

export type PipelineRetryConclusionEdgeChange =
  'added' | 'removed' | 'increased' | 'decreased' | 'unchanged';

export type PipelineRetryEdgeUnknownReason =
  | 'baseline_absent_workflow'
  | 'baseline_missing_ordinals'
  | 'baseline_pending_adjacency'
  | 'baseline_pending_latest_attempt'
  | 'baseline_truncated'
  | 'current_absent_workflow'
  | 'current_missing_ordinals'
  | 'current_pending_adjacency'
  | 'current_pending_latest_attempt'
  | 'current_truncated';

export interface PipelineRetryConclusionEdgeDelta {
  readonly workflowId: string;
  readonly fromConclusion: PipelineRunConclusion;
  readonly toConclusion: PipelineRunConclusion;
  readonly baselineCount: number;
  readonly currentCount: number;
  readonly countDelta: number;
  readonly change: PipelineRetryConclusionEdgeChange;
  readonly baselineWitnesses: readonly PipelineRetryConclusionEdgeWitness[];
  readonly currentWitnesses: readonly PipelineRetryConclusionEdgeWitness[];
}

export interface PipelineWorkflowRetryConclusionEdgeComparison {
  readonly workflowId: string;
  readonly comparability: 'complete' | 'unknown';
  readonly unknownReasons: readonly PipelineRetryEdgeUnknownReason[];
  readonly finalConclusionTotalsEqual: boolean;
  readonly retryPathChanged: boolean;
  readonly baseline: PipelineWorkflowRetryConclusionEdges;
  readonly current: PipelineWorkflowRetryConclusionEdges;
  readonly edgeDeltas: readonly PipelineRetryConclusionEdgeDelta[];
  readonly changedEdges: readonly PipelineRetryConclusionEdgeDelta[];
}

export interface PipelineRetryConclusionEdgeComparison {
  readonly provenance: PipelineRetryConclusionEdgeProvenance;
  readonly bounds: {
    readonly maxWorkflows: number;
    readonly maxRecordsPerSide: number;
    readonly maxTotalRecords: number;
  };
  readonly repositoryId: number;
  readonly baselineScope: PipelineRunScope;
  readonly currentScope: PipelineRunScope;
  readonly baselineStatus: PipelineRunHistoryStatus;
  readonly currentStatus: PipelineRunHistoryStatus;
  readonly baselineTruncated: boolean;
  readonly currentTruncated: boolean;
  readonly baselineDeduplicatedCount: number;
  readonly currentDeduplicatedCount: number;
  readonly baselineIgnoredOtherHeadCount: number;
  readonly currentIgnoredOtherHeadCount: number;
  readonly baselineIgnoredUnrelatedWorkflowCount: number;
  readonly currentIgnoredUnrelatedWorkflowCount: number;
  readonly determinateWorkflowIds: readonly string[];
  readonly unknownWorkflowIds: readonly string[];
  readonly changedEdges: readonly PipelineRetryConclusionEdgeDelta[];
  readonly workflows: readonly PipelineWorkflowRetryConclusionEdgeComparison[];
}

export interface PipelineChangedRetryEdgeWitness {
  readonly workflowId: string;
  readonly side: 'baseline' | 'current';
  readonly change: Exclude<PipelineRetryConclusionEdgeChange, 'unchanged'>;
  readonly fromConclusion: PipelineRunConclusion;
  readonly toConclusion: PipelineRunConclusion;
  readonly runId: number;
  readonly fromAttempt: number;
  readonly toAttempt: number;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareEdgeWitnesses(
  left: PipelineRetryConclusionEdgeWitness,
  right: PipelineRetryConclusionEdgeWitness,
): number {
  return (
    compareText(left.workflowId, right.workflowId) ||
    left.runId - right.runId ||
    left.fromAttempt - right.fromAttempt ||
    left.toAttempt - right.toAttempt
  );
}

function comparePendingLosses(
  left: PipelinePendingAdjacencyLoss,
  right: PipelinePendingAdjacencyLoss,
): number {
  return (
    compareText(left.workflowId, right.workflowId) ||
    left.runId - right.runId ||
    left.fromAttempt - right.fromAttempt ||
    left.toAttempt - right.toAttempt
  );
}

function compareMissingLosses(
  left: PipelineMissingOrdinalAdjacencyLoss,
  right: PipelineMissingOrdinalAdjacencyLoss,
): number {
  return (
    compareText(left.workflowId, right.workflowId) ||
    left.runId - right.runId ||
    left.missingInterval.start - right.missingInterval.start ||
    left.missingInterval.end - right.missingInterval.end
  );
}

function edgePairKey(
  fromConclusion: PipelineRunConclusion,
  toConclusion: PipelineRunConclusion,
): string {
  return `${fromConclusion}\0${toConclusion}`;
}

function buildRunEdges(
  run: PipelineRunProjection,
  runCoverage: PipelineRunAttemptCoverage,
): PipelineRunRetryConclusionEdges {
  const attemptByOrdinal = new Map<number, PipelineRunAttempt>();
  for (const entry of run.attempts) {
    attemptByOrdinal.set(entry.attempt, entry);
  }

  const edges: PipelineRetryConclusionEdgeWitness[] = [];
  const pendingAdjacencyLosses: PipelinePendingAdjacencyLoss[] = [];

  for (let index = 1; index < run.attempts.length; index += 1) {
    const previous = run.attempts[index - 1]!;
    const next = run.attempts[index]!;

    // Never bridge missing attempt ordinals; gaps are reported separately via attempt coverage.
    if (next.attempt - previous.attempt !== 1) {
      continue;
    }

    if (previous.status === 'completed' && next.status === 'completed') {
      if (previous.conclusion === null || next.conclusion === null) {
        throw new PipelineRunHistoryError('invalid_input');
      }
      edges.push(
        Object.freeze({
          workflowId: run.workflowId,
          runId: run.runId,
          fromAttempt: previous.attempt,
          toAttempt: next.attempt,
          fromConclusion: previous.conclusion,
          toConclusion: next.conclusion,
        }),
      );
    } else {
      pendingAdjacencyLosses.push(
        Object.freeze({
          kind: 'pending_attempt',
          workflowId: run.workflowId,
          runId: run.runId,
          fromAttempt: previous.attempt,
          toAttempt: next.attempt,
          fromStatus: previous.status,
          fromConclusion: previous.conclusion,
          toStatus: next.status,
          toConclusion: next.conclusion,
        }),
      );
    }
  }

  const missingOrdinalAdjacencyLosses: PipelineMissingOrdinalAdjacencyLoss[] = [];
  for (const interval of runCoverage.missingIntervals) {
    const isPrefix = interval.start === 1;
    const preceding = isPrefix ? null : (attemptByOrdinal.get(interval.start - 1) ?? null);
    const following = attemptByOrdinal.get(interval.end + 1);
    if (!following || (!isPrefix && !preceding)) {
      throw new PipelineRunHistoryError('invalid_input');
    }

    const missingAttemptCount = interval.end - interval.start + 1;
    const lostAdjacentPairCount = isPrefix ? missingAttemptCount : missingAttemptCount + 1;

    missingOrdinalAdjacencyLosses.push(
      Object.freeze({
        kind: 'missing_ordinals',
        gapKind: isPrefix ? 'prefix' : 'interior',
        workflowId: run.workflowId,
        runId: run.runId,
        missingInterval: Object.freeze({ start: interval.start, end: interval.end }),
        missingAttemptCount,
        lostAdjacentPairCount,
        precedingAttempt: preceding ? preceding.attempt : null,
        precedingStatus: preceding ? preceding.status : null,
        precedingConclusion: preceding ? preceding.conclusion : null,
        followingAttempt: following.attempt,
        followingStatus: following.status,
        followingConclusion: following.conclusion,
      }),
    );
  }

  edges.sort(compareEdgeWitnesses);
  pendingAdjacencyLosses.sort(comparePendingLosses);
  missingOrdinalAdjacencyLosses.sort(compareMissingLosses);

  return Object.freeze({
    workflowId: run.workflowId,
    runId: run.runId,
    state: run.state,
    conclusion: run.conclusion,
    latestAttempt: Object.freeze({ ...run.latestAttempt }),
    observedAttemptCount: runCoverage.observedAttemptCount,
    highestObservedAttempt: runCoverage.highestObservedAttempt,
    missingIntervals: runCoverage.missingIntervals,
    missingAttemptCount: runCoverage.missingAttemptCount,
    hasAttemptGaps: runCoverage.hasAttemptGaps,
    edges: Object.freeze(edges),
    pendingAdjacencyLosses: Object.freeze(pendingAdjacencyLosses),
    missingOrdinalAdjacencyLosses: Object.freeze(missingOrdinalAdjacencyLosses),
  });
}

function buildFinalConclusionCounts(
  runs: readonly PipelineRunRetryConclusionEdges[],
): Readonly<Partial<Record<PipelineRunConclusion, number>>> {
  const counts = new Map<PipelineRunConclusion, number>();
  for (const run of runs) {
    if (run.state === 'completed' && run.conclusion !== null) {
      counts.set(run.conclusion, (counts.get(run.conclusion) ?? 0) + 1);
    }
  }
  const ordered: Partial<Record<PipelineRunConclusion, number>> = {};
  for (const conclusion of CANONICAL_CONCLUSIONS) {
    const count = counts.get(conclusion);
    if (count !== undefined && count > 0) {
      ordered[conclusion] = count;
    }
  }
  return Object.freeze(ordered);
}

function groupWorkflowEdges(
  workflowId: string,
  runs: readonly PipelineRunRetryConclusionEdges[],
): readonly PipelineRetryConclusionEdgeGroup[] {
  const grouped = new Map<
    string,
    {
      fromConclusion: PipelineRunConclusion;
      toConclusion: PipelineRunConclusion;
      witnesses: PipelineRetryConclusionEdgeWitness[];
    }
  >();

  for (const run of runs) {
    for (const witness of run.edges) {
      const key = edgePairKey(witness.fromConclusion, witness.toConclusion);
      let bucket = grouped.get(key);
      if (!bucket) {
        bucket = {
          fromConclusion: witness.fromConclusion,
          toConclusion: witness.toConclusion,
          witnesses: [],
        };
        grouped.set(key, bucket);
      }
      bucket.witnesses.push(witness);
    }
  }

  const edgeGroups: PipelineRetryConclusionEdgeGroup[] = [...grouped.values()]
    .sort(
      (left, right) =>
        compareText(left.fromConclusion, right.fromConclusion) ||
        compareText(left.toConclusion, right.toConclusion),
    )
    .map((bucket) => {
      const witnesses = Object.freeze([...bucket.witnesses].sort(compareEdgeWitnesses));
      return Object.freeze({
        workflowId,
        fromConclusion: bucket.fromConclusion,
        toConclusion: bucket.toConclusion,
        count: witnesses.length,
        witnesses,
      });
    });

  return Object.freeze(edgeGroups);
}

function buildWorkflowEdges(
  workflow: PipelineWorkflowHistory,
  workflowCoverage: PipelineWorkflowAttemptCoverage,
): PipelineWorkflowRetryConclusionEdges {
  const coverageByRunId = new Map<number, PipelineRunAttemptCoverage>(
    workflowCoverage.runs.map((run) => [run.runId, run]),
  );

  const runs: PipelineRunRetryConclusionEdges[] = workflow.runs.map((run) => {
    const runCoverage = coverageByRunId.get(run.runId);
    if (!runCoverage) {
      throw new PipelineRunHistoryError('invalid_input');
    }
    return buildRunEdges(run, runCoverage);
  });

  const pendingAdjacencyLosses = Object.freeze(
    runs.flatMap((run) => run.pendingAdjacencyLosses).sort(comparePendingLosses),
  );
  const missingOrdinalAdjacencyLosses = Object.freeze(
    runs.flatMap((run) => run.missingOrdinalAdjacencyLosses).sort(compareMissingLosses),
  );
  const edgeGroups = groupWorkflowEdges(workflow.workflowId, runs);

  let completedRunCount = 0;
  let pendingRunCount = 0;
  for (const run of runs) {
    if (run.state === 'completed') {
      completedRunCount += 1;
    } else {
      pendingRunCount += 1;
    }
  }

  return Object.freeze({
    workflowId: workflow.workflowId,
    status: workflow.status,
    absent: workflowCoverage.absent,
    hasPendingRun: workflowCoverage.hasPendingRun,
    hasAttemptGaps: workflowCoverage.hasAttemptGaps,
    hasPendingAdjacencyLoss: pendingAdjacencyLosses.length > 0,
    hasMissingOrdinalAdjacencyLoss: missingOrdinalAdjacencyLosses.length > 0,
    runCount: runs.length,
    completedRunCount,
    pendingRunCount,
    observedAttemptCount: workflowCoverage.observedAttemptCount,
    missingAttemptCount: workflowCoverage.missingAttemptCount,
    finalConclusionCounts: buildFinalConclusionCounts(runs),
    edgeGroups,
    pendingAdjacencyLosses,
    missingOrdinalAdjacencyLosses,
    runs: Object.freeze(runs),
  });
}

/**
 * Projects immediately adjacent completed conclusion transitions within each run
 * from caller-supplied Actions run history using {@link projectPipelineRunHistory}
 * and {@link assessPipelineAttemptCoverage}.
 *
 * Transitions are grouped by workflow and ordered conclusion pair with exact run
 * and attempt witnesses. Gaps in attempt ordinals are never bridged, separate runs
 * are never combined, and adjacency lost to pending attempts or missing ordinals
 * is reported separately.
 *
 * This internal `static_tool` module performs no network or GitHub Actions calls,
 * executes no workflows, and infers no causes.
 */
export function projectPipelineRetryConclusionEdges(
  request: PipelineRunHistoryRequest,
): PipelineRetryConclusionEdgeProjection {
  const projection = projectPipelineRunHistory(request);
  const coverage = assessPipelineAttemptCoverage(projection);

  const coverageByWorkflow = new Map<string, PipelineWorkflowAttemptCoverage>(
    coverage.workflows.map((workflow) => [workflow.workflowId, workflow]),
  );

  const workflows: PipelineWorkflowRetryConclusionEdges[] = projection.workflows.map((workflow) => {
    const workflowCoverage = coverageByWorkflow.get(workflow.workflowId);
    if (!workflowCoverage) {
      throw new PipelineRunHistoryError('invalid_input');
    }
    return buildWorkflowEdges(workflow, workflowCoverage);
  });

  const edgeGroups = Object.freeze(workflows.flatMap((workflow) => workflow.edgeGroups));
  const pendingAdjacencyLosses = Object.freeze(
    workflows.flatMap((workflow) => workflow.pendingAdjacencyLosses).sort(comparePendingLosses),
  );
  const missingOrdinalAdjacencyLosses = Object.freeze(
    workflows
      .flatMap((workflow) => workflow.missingOrdinalAdjacencyLosses)
      .sort(compareMissingLosses),
  );

  return Object.freeze({
    provenance: STATIC_TOOL_PROVENANCE,
    bounds: Object.freeze({
      maxWorkflows: PIPELINE_RETRY_CONCLUSION_EDGES_MAX_WORKFLOWS,
      maxRecords: PIPELINE_RETRY_CONCLUSION_EDGES_MAX_RECORDS_PER_SIDE,
    }),
    status: projection.status,
    scope: projection.scope,
    truncated: projection.truncated,
    hasAbsentWorkflows: coverage.hasAbsentWorkflows,
    hasPendingLatestAttempt: coverage.hasPendingLatestAttempt,
    hasAttemptGaps: coverage.hasAttemptGaps,
    hasPendingAdjacencyLoss: pendingAdjacencyLosses.length > 0,
    hasMissingOrdinalAdjacencyLoss: missingOrdinalAdjacencyLosses.length > 0,
    observedAttemptCount: coverage.observedAttemptCount,
    missingAttemptCount: coverage.missingAttemptCount,
    deduplicatedCount: projection.deduplicatedCount,
    ignoredOtherHeadCount: projection.ignoredOtherHeadCount,
    ignoredUnrelatedWorkflowCount: projection.ignoredUnrelatedWorkflowCount,
    edgeGroups,
    pendingAdjacencyLosses,
    missingOrdinalAdjacencyLosses,
    workflows: Object.freeze(workflows),
  });
}

function validateSideInput(value: unknown): asserts value is PipelineRetryConclusionEdgeSideInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PipelineRunHistoryError('invalid_input');
  }
}

function finalTotalsMatch(
  baseline: PipelineWorkflowRetryConclusionEdges,
  current: PipelineWorkflowRetryConclusionEdges,
): boolean {
  if (
    baseline.runCount !== current.runCount ||
    baseline.completedRunCount !== current.completedRunCount ||
    baseline.pendingRunCount !== current.pendingRunCount
  ) {
    return false;
  }
  for (const conclusion of CANONICAL_CONCLUSIONS) {
    if (
      (baseline.finalConclusionCounts[conclusion] ?? 0) !==
      (current.finalConclusionCounts[conclusion] ?? 0)
    ) {
      return false;
    }
  }
  return true;
}

function classifyEdgeChange(
  baselineCount: number,
  currentCount: number,
): PipelineRetryConclusionEdgeChange {
  if (baselineCount === 0 && currentCount > 0) {
    return 'added';
  }
  if (baselineCount > 0 && currentCount === 0) {
    return 'removed';
  }
  if (currentCount > baselineCount) {
    return 'increased';
  }
  if (currentCount < baselineCount) {
    return 'decreased';
  }
  return 'unchanged';
}

function collectWorkflowUnknownReasons(
  baselineTruncated: boolean,
  currentTruncated: boolean,
  baseline: PipelineWorkflowRetryConclusionEdges,
  current: PipelineWorkflowRetryConclusionEdges,
): readonly PipelineRetryEdgeUnknownReason[] {
  const reasons: PipelineRetryEdgeUnknownReason[] = [];
  if (baseline.absent) {
    reasons.push('baseline_absent_workflow');
  }
  if (baseline.hasMissingOrdinalAdjacencyLoss) {
    reasons.push('baseline_missing_ordinals');
  }
  if (baseline.hasPendingAdjacencyLoss) {
    reasons.push('baseline_pending_adjacency');
  }
  if (baseline.hasPendingRun) {
    reasons.push('baseline_pending_latest_attempt');
  }
  if (baselineTruncated) {
    reasons.push('baseline_truncated');
  }
  if (current.absent) {
    reasons.push('current_absent_workflow');
  }
  if (current.hasMissingOrdinalAdjacencyLoss) {
    reasons.push('current_missing_ordinals');
  }
  if (current.hasPendingAdjacencyLoss) {
    reasons.push('current_pending_adjacency');
  }
  if (current.hasPendingRun) {
    reasons.push('current_pending_latest_attempt');
  }
  if (currentTruncated) {
    reasons.push('current_truncated');
  }
  return Object.freeze(reasons);
}

function compareWorkflowEdgeGroups(
  workflowId: string,
  baseline: PipelineWorkflowRetryConclusionEdges,
  current: PipelineWorkflowRetryConclusionEdges,
): readonly PipelineRetryConclusionEdgeDelta[] {
  const baselineByPair = new Map<string, PipelineRetryConclusionEdgeGroup>(
    baseline.edgeGroups.map((group) => [
      edgePairKey(group.fromConclusion, group.toConclusion),
      group,
    ]),
  );
  const currentByPair = new Map<string, PipelineRetryConclusionEdgeGroup>(
    current.edgeGroups.map((group) => [
      edgePairKey(group.fromConclusion, group.toConclusion),
      group,
    ]),
  );

  const pairKeys = new Set<string>([...baselineByPair.keys(), ...currentByPair.keys()]);
  const pairs: { fromConclusion: PipelineRunConclusion; toConclusion: PipelineRunConclusion }[] =
    [];
  for (const key of pairKeys) {
    const sample = baselineByPair.get(key) ?? currentByPair.get(key)!;
    pairs.push({
      fromConclusion: sample.fromConclusion,
      toConclusion: sample.toConclusion,
    });
  }
  pairs.sort(
    (left, right) =>
      compareText(left.fromConclusion, right.fromConclusion) ||
      compareText(left.toConclusion, right.toConclusion),
  );

  const emptyWitnesses: readonly PipelineRetryConclusionEdgeWitness[] = Object.freeze([]);
  const deltas = pairs.map(({ fromConclusion, toConclusion }) => {
    const key = edgePairKey(fromConclusion, toConclusion);
    const baselineGroup = baselineByPair.get(key);
    const currentGroup = currentByPair.get(key);
    const baselineCount = baselineGroup ? baselineGroup.count : 0;
    const currentCount = currentGroup ? currentGroup.count : 0;
    return Object.freeze({
      workflowId,
      fromConclusion,
      toConclusion,
      baselineCount,
      currentCount,
      countDelta: currentCount - baselineCount,
      change: classifyEdgeChange(baselineCount, currentCount),
      baselineWitnesses: baselineGroup ? baselineGroup.witnesses : emptyWitnesses,
      currentWitnesses: currentGroup ? currentGroup.witnesses : emptyWitnesses,
    });
  });

  return Object.freeze(deltas);
}

/**
 * Performs a bounded, offline comparison of adjacent completed retry conclusion
 * edges between two caller-authorized Actions run histories for the same repository
 * and expected workflow inventory.
 *
 * Final workflow conclusion totals can remain identical while retry transition
 * paths differ. Workflows whose adjacency is incomplete due to truncation, missing
 * attempt ordinals, pending attempts, or absent runs are marked `comparability: 'unknown'`
 * with explicit reasons so callers can keep unknowns separate from determinate deltas.
 */
export function comparePipelineRetryConclusionEdges(
  request: PipelineRetryConclusionEdgeComparisonRequest,
): PipelineRetryConclusionEdgeComparison {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new PipelineRunHistoryError('invalid_input');
  }
  validateSideInput(request.baseline);
  validateSideInput(request.current);

  const baselineProjection = projectPipelineRetryConclusionEdges({
    scope: request.baseline.scope,
    workflowIds: request.workflowIds,
    records: request.baseline.records,
    ...(request.baseline.truncated !== undefined ? { truncated: request.baseline.truncated } : {}),
  });

  const currentProjection = projectPipelineRetryConclusionEdges({
    scope: request.current.scope,
    workflowIds: request.workflowIds,
    records: request.current.records,
    ...(request.current.truncated !== undefined ? { truncated: request.current.truncated } : {}),
  });

  if (baselineProjection.scope.repositoryId !== currentProjection.scope.repositoryId) {
    throw new PipelineRunHistoryError('invalid_scope');
  }

  const currentByWorkflow = new Map<string, PipelineWorkflowRetryConclusionEdges>(
    currentProjection.workflows.map((workflow) => [workflow.workflowId, workflow]),
  );

  const workflows: PipelineWorkflowRetryConclusionEdgeComparison[] = [];
  const determinateWorkflowIds: string[] = [];
  const unknownWorkflowIds: string[] = [];

  for (const baselineWorkflow of baselineProjection.workflows) {
    const currentWorkflow = currentByWorkflow.get(baselineWorkflow.workflowId)!;
    const unknownReasons = collectWorkflowUnknownReasons(
      baselineProjection.truncated,
      currentProjection.truncated,
      baselineWorkflow,
      currentWorkflow,
    );
    const comparability = unknownReasons.length === 0 ? 'complete' : 'unknown';
    if (comparability === 'complete') {
      determinateWorkflowIds.push(baselineWorkflow.workflowId);
    } else {
      unknownWorkflowIds.push(baselineWorkflow.workflowId);
    }

    const edgeDeltas = compareWorkflowEdgeGroups(
      baselineWorkflow.workflowId,
      baselineWorkflow,
      currentWorkflow,
    );
    const changedEdges = Object.freeze(edgeDeltas.filter((delta) => delta.change !== 'unchanged'));

    workflows.push(
      Object.freeze({
        workflowId: baselineWorkflow.workflowId,
        comparability,
        unknownReasons,
        finalConclusionTotalsEqual: finalTotalsMatch(baselineWorkflow, currentWorkflow),
        retryPathChanged: changedEdges.length > 0,
        baseline: baselineWorkflow,
        current: currentWorkflow,
        edgeDeltas,
        changedEdges,
      }),
    );
  }

  const changedEdges = Object.freeze(workflows.flatMap((workflow) => workflow.changedEdges));

  return Object.freeze({
    provenance: STATIC_TOOL_PROVENANCE,
    bounds: Object.freeze({
      maxWorkflows: PIPELINE_RETRY_CONCLUSION_EDGES_MAX_WORKFLOWS,
      maxRecordsPerSide: PIPELINE_RETRY_CONCLUSION_EDGES_MAX_RECORDS_PER_SIDE,
      maxTotalRecords: PIPELINE_RETRY_CONCLUSION_EDGES_MAX_TOTAL_RECORDS,
    }),
    repositoryId: baselineProjection.scope.repositoryId,
    baselineScope: baselineProjection.scope,
    currentScope: currentProjection.scope,
    baselineStatus: baselineProjection.status,
    currentStatus: currentProjection.status,
    baselineTruncated: baselineProjection.truncated,
    currentTruncated: currentProjection.truncated,
    baselineDeduplicatedCount: baselineProjection.deduplicatedCount,
    currentDeduplicatedCount: currentProjection.deduplicatedCount,
    baselineIgnoredOtherHeadCount: baselineProjection.ignoredOtherHeadCount,
    currentIgnoredOtherHeadCount: currentProjection.ignoredOtherHeadCount,
    baselineIgnoredUnrelatedWorkflowCount: baselineProjection.ignoredUnrelatedWorkflowCount,
    currentIgnoredUnrelatedWorkflowCount: currentProjection.ignoredUnrelatedWorkflowCount,
    determinateWorkflowIds: Object.freeze(determinateWorkflowIds),
    unknownWorkflowIds: Object.freeze(unknownWorkflowIds),
    changedEdges,
    workflows: Object.freeze(workflows),
  });
}

/**
 * Extracts exact witness records for all changed retry conclusion edges on workflows
 * with `comparability: 'complete'`, keeping `unknown` workflows out of scored results.
 */
export function extractDeterminateChangedRetryEdgeWitnesses(
  comparison: PipelineRetryConclusionEdgeComparison,
): readonly PipelineChangedRetryEdgeWitness[] {
  const witnesses: PipelineChangedRetryEdgeWitness[] = [];

  for (const workflow of comparison.workflows) {
    if (workflow.comparability !== 'complete') {
      continue;
    }
    for (const delta of workflow.changedEdges) {
      if (delta.change === 'unchanged') {
        continue;
      }
      for (const witness of delta.baselineWitnesses) {
        witnesses.push(
          Object.freeze({
            workflowId: delta.workflowId,
            side: 'baseline',
            change: delta.change,
            fromConclusion: delta.fromConclusion,
            toConclusion: delta.toConclusion,
            runId: witness.runId,
            fromAttempt: witness.fromAttempt,
            toAttempt: witness.toAttempt,
          }),
        );
      }
      for (const witness of delta.currentWitnesses) {
        witnesses.push(
          Object.freeze({
            workflowId: delta.workflowId,
            side: 'current',
            change: delta.change,
            fromConclusion: delta.fromConclusion,
            toConclusion: delta.toConclusion,
            runId: witness.runId,
            fromAttempt: witness.fromAttempt,
            toAttempt: witness.toAttempt,
          }),
        );
      }
    }
  }

  witnesses.sort(
    (left, right) =>
      compareText(left.workflowId, right.workflowId) ||
      compareText(left.fromConclusion, right.fromConclusion) ||
      compareText(left.toConclusion, right.toConclusion) ||
      compareText(left.side, right.side) ||
      left.runId - right.runId ||
      left.fromAttempt - right.fromAttempt ||
      left.toAttempt - right.toAttempt,
  );

  return Object.freeze(witnesses);
}
