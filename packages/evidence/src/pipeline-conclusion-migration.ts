import {
  PipelineRunHistoryError,
  projectPipelineRunHistory,
  type PipelineRunConclusion,
  type PipelineRunHistoryRecord,
  type PipelineRunHistoryStatus,
  type PipelineRunScope,
} from './pipeline-run-history.js';

const CONCLUSIONS: readonly PipelineRunConclusion[] = [
  'success',
  'failure',
  'cancelled',
  'skipped',
  'timed_out',
  'action_required',
  'neutral',
  'stale',
  'startup_failure',
];

export interface PipelineConclusionMigrationSideInput {
  readonly scope: PipelineRunScope;
  readonly records: readonly PipelineRunHistoryRecord[];
  readonly truncated?: boolean;
}

export interface PipelineConclusionMigrationRequest {
  readonly workflowIds: readonly string[];
  readonly baseline: PipelineConclusionMigrationSideInput;
  readonly current: PipelineConclusionMigrationSideInput;
}

export interface PipelineConclusionMigrationRun {
  readonly runId: number;
  readonly effectiveAttempt: number;
  readonly conclusion: PipelineRunConclusion;
}

export type PipelineConclusionCounts = Readonly<Record<PipelineRunConclusion, number>>;

export interface PipelineConclusionMigrationSide {
  readonly status: PipelineRunHistoryStatus;
  /** Counts of observed, completed runs by their normalized final conclusion. */
  readonly counts: PipelineConclusionCounts;
  readonly completedRunCount: number;
  readonly completedRuns: readonly PipelineConclusionMigrationRun[];
  readonly pendingRunCount: number;
}

export interface PipelineConclusionTransition {
  readonly conclusion: PipelineRunConclusion;
  readonly baselineCount: number;
  readonly currentCount: number;
  readonly delta: number;
}

export interface PipelineConclusionMigrationWorkflow {
  readonly workflowId: string;
  readonly baseline: PipelineConclusionMigrationSide;
  readonly current: PipelineConclusionMigrationSide;
  readonly transitions: readonly PipelineConclusionTransition[];
}

export interface PipelineConclusionMigrationProjection {
  readonly repositoryId: number;
  readonly evidenceLevel: 'static_tool';
  readonly baselineStatus: PipelineRunHistoryStatus;
  readonly currentStatus: PipelineRunHistoryStatus;
  readonly baselineDeduplicatedCount: number;
  readonly currentDeduplicatedCount: number;
  readonly workflows: readonly PipelineConclusionMigrationWorkflow[];
}

function emptyCounts(): Record<PipelineRunConclusion, number> {
  return Object.fromEntries(CONCLUSIONS.map((conclusion) => [conclusion, 0])) as Record<
    PipelineRunConclusion,
    number
  >;
}

function summarizeSide(
  status: PipelineRunHistoryStatus,
  runs: readonly {
    readonly runId: number;
    readonly state: 'pending' | 'completed';
    readonly latestAttempt: {
      readonly attempt: number;
      readonly conclusion: PipelineRunConclusion | null;
    };
  }[],
): PipelineConclusionMigrationSide {
  const counts = emptyCounts();
  const completedRuns: PipelineConclusionMigrationRun[] = [];
  let pendingRunCount = 0;

  for (const run of runs) {
    if (run.state === 'pending') {
      pendingRunCount += 1;
      continue;
    }
    const conclusion = run.latestAttempt.conclusion;
    if (conclusion === null) {
      throw new PipelineRunHistoryError('invalid_input');
    }
    counts[conclusion] += 1;
    completedRuns.push(
      Object.freeze({
        runId: run.runId,
        effectiveAttempt: run.latestAttempt.attempt,
        conclusion,
      }),
    );
  }

  return Object.freeze({
    status,
    counts: Object.freeze(counts),
    completedRunCount: completedRuns.length,
    completedRuns: Object.freeze(completedRuns),
    pendingRunCount,
  });
}

function validateSide(value: unknown): asserts value is PipelineConclusionMigrationSideInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PipelineRunHistoryError('invalid_input');
  }
}

/**
 * Compares exact normalized final conclusions per workflow across two bounded,
 * caller-supplied head histories. Runs are counted independently on each side;
 * run IDs are retained as evidence and are never paired across heads.
 */
export function projectPipelineConclusionMigration(
  request: PipelineConclusionMigrationRequest,
): PipelineConclusionMigrationProjection {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new PipelineRunHistoryError('invalid_input');
  }
  validateSide(request.baseline);
  validateSide(request.current);

  const baseline = projectPipelineRunHistory({
    scope: request.baseline.scope,
    workflowIds: request.workflowIds,
    records: request.baseline.records,
    ...(request.baseline.truncated !== undefined ? { truncated: request.baseline.truncated } : {}),
  });
  const current = projectPipelineRunHistory({
    scope: request.current.scope,
    workflowIds: request.workflowIds,
    records: request.current.records,
    ...(request.current.truncated !== undefined ? { truncated: request.current.truncated } : {}),
  });
  if (baseline.scope.repositoryId !== current.scope.repositoryId) {
    throw new PipelineRunHistoryError('invalid_scope');
  }

  const currentWorkflows = new Map(
    current.workflows.map((workflow) => [workflow.workflowId, workflow]),
  );
  const workflows = baseline.workflows.map((before) => {
    const after = currentWorkflows.get(before.workflowId)!;
    const baselineSide = summarizeSide(before.status, before.runs);
    const currentSide = summarizeSide(after.status, after.runs);
    const transitions = CONCLUSIONS.map((conclusion) =>
      Object.freeze({
        conclusion,
        baselineCount: baselineSide.counts[conclusion],
        currentCount: currentSide.counts[conclusion],
        delta: currentSide.counts[conclusion] - baselineSide.counts[conclusion],
      }),
    );
    return Object.freeze({
      workflowId: before.workflowId,
      baseline: baselineSide,
      current: currentSide,
      transitions: Object.freeze(transitions),
    });
  });

  return Object.freeze({
    repositoryId: baseline.scope.repositoryId,
    evidenceLevel: 'static_tool',
    baselineStatus: baseline.status,
    currentStatus: current.status,
    baselineDeduplicatedCount: baseline.deduplicatedCount,
    currentDeduplicatedCount: current.deduplicatedCount,
    workflows: Object.freeze(workflows),
  });
}
