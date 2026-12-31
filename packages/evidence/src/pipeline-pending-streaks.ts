import {
  PipelineRunHistoryError,
  projectPipelineRunHistory,
  type PipelineRunHistoryProjection,
  type PipelineRunHistoryRequest,
  type PipelineRunHistoryStatus,
  type PipelineWorkflowHistory,
} from './pipeline-run-history.js';

export const PIPELINE_PENDING_STREAKS_MAX_HEADS = 32;

export type PipelinePendingObservationState = 'pending' | 'completed' | 'missing' | 'uncertain';

export interface PipelinePendingObservation {
  readonly headIndex: number;
  readonly headSha: string;
  readonly state: PipelinePendingObservationState;
  readonly projectionStatus: PipelineRunHistoryStatus;
  readonly truncated: boolean;
  readonly pendingRunIds: readonly number[];
}

export interface PipelinePendingStreakWitness {
  readonly headIndex: number;
  readonly headSha: string;
  readonly pendingRunIds: readonly number[];
}

export interface PipelinePendingStreak {
  readonly workflowId: string;
  readonly startHeadIndex: number;
  readonly endHeadIndex: number;
  readonly startHeadSha: string;
  readonly endHeadSha: string;
  readonly headCount: number;
  readonly witnesses: readonly PipelinePendingStreakWitness[];
}

export interface PipelineWorkflowPendingSummary {
  readonly workflowId: string;
  readonly uncertain: boolean;
  readonly observations: readonly PipelinePendingObservation[];
  readonly streaks: readonly PipelinePendingStreak[];
}

export interface PipelinePendingStreaksSummary {
  readonly repositoryId: number;
  readonly workflowIds: readonly string[];
  readonly headShas: readonly string[];
  readonly uncertain: boolean;
  readonly uncertainHeadShas: readonly string[];
  readonly totalIgnoredOtherHeadCount: number;
  readonly totalIgnoredUnrelatedWorkflowCount: number;
  readonly totalDeduplicatedCount: number;
  readonly workflows: readonly PipelineWorkflowPendingSummary[];
  readonly streaks: readonly PipelinePendingStreak[];
}

function classifyObservation(
  workflow: PipelineWorkflowHistory,
  truncated: boolean,
): PipelinePendingObservationState {
  if (truncated || workflow.status === 'incomplete') {
    return 'uncertain';
  }
  if (workflow.status === 'pending') {
    return 'pending';
  }
  if (workflow.status === 'missing') {
    return 'missing';
  }
  return 'completed';
}

function buildStreak(
  workflowId: string,
  observations: readonly PipelinePendingObservation[],
): PipelinePendingStreak {
  const first = observations[0]!;
  const last = observations[observations.length - 1]!;
  const witnesses = observations.map((observation) =>
    Object.freeze({
      headIndex: observation.headIndex,
      headSha: observation.headSha,
      pendingRunIds: observation.pendingRunIds,
    }),
  );

  return Object.freeze({
    workflowId,
    startHeadIndex: first.headIndex,
    endHeadIndex: last.headIndex,
    startHeadSha: first.headSha,
    endHeadSha: last.headSha,
    headCount: observations.length,
    witnesses: Object.freeze(witnesses),
  });
}

function extractMaximalStreaks(
  workflowId: string,
  observations: readonly PipelinePendingObservation[],
): readonly PipelinePendingStreak[] {
  const streaks: PipelinePendingStreak[] = [];
  let current: PipelinePendingObservation[] = [];

  for (const observation of observations) {
    if (observation.state === 'pending') {
      current.push(observation);
      continue;
    }
    if (current.length >= 2) {
      streaks.push(buildStreak(workflowId, current));
    }
    current = [];
  }

  if (current.length >= 2) {
    streaks.push(buildStreak(workflowId, current));
  }

  return Object.freeze(streaks);
}

/**
 * Summarizes maximal consecutive pending stretches of two or more distinct review heads
 * per expected workflow from caller-ordered offline run history requests.
 *
 * Reuses {@link projectPipelineRunHistory} on each head so retries, duplicates, other-head
 * records, and per-head bounds follow the same validation rules. A completed, missing, or
 * truncated observation breaks continuity; truncated heads stay explicitly uncertain.
 *
 * Performs no service queries, assumes no timeouts, and makes no check decisions.
 */
export function summarizePipelinePendingStreaks(
  requests: readonly PipelineRunHistoryRequest[],
): PipelinePendingStreaksSummary {
  if (!Array.isArray(requests) || requests.length === 0) {
    throw new PipelineRunHistoryError('invalid_input');
  }
  if (requests.length > PIPELINE_PENDING_STREAKS_MAX_HEADS) {
    throw new PipelineRunHistoryError('size_limit');
  }

  const projections: PipelineRunHistoryProjection[] = [];
  const seenHeads = new Set<string>();
  let repositoryId: number | null = null;
  let workflowIds: string[] | null = null;

  for (const request of requests) {
    const projection = projectPipelineRunHistory(request);

    if (repositoryId === null) {
      repositoryId = projection.scope.repositoryId;
    } else if (projection.scope.repositoryId !== repositoryId) {
      throw new PipelineRunHistoryError('invalid_scope');
    }

    if (seenHeads.has(projection.scope.headSha)) {
      throw new PipelineRunHistoryError('invalid_scope');
    }
    seenHeads.add(projection.scope.headSha);

    const projectedWorkflowIds = projection.workflows.map((workflow) => workflow.workflowId);
    if (workflowIds === null) {
      workflowIds = projectedWorkflowIds;
    } else if (
      projectedWorkflowIds.length !== workflowIds.length ||
      projectedWorkflowIds.some((workflowId, index) => workflowId !== workflowIds![index])
    ) {
      throw new PipelineRunHistoryError('invalid_input');
    }

    projections.push(projection);
  }

  const headShas = projections.map((projection) => projection.scope.headSha);
  const uncertainHeadShas = projections
    .filter((projection) => projection.truncated)
    .map((projection) => projection.scope.headSha);

  let totalIgnoredOtherHeadCount = 0;
  let totalIgnoredUnrelatedWorkflowCount = 0;
  let totalDeduplicatedCount = 0;
  for (const projection of projections) {
    totalIgnoredOtherHeadCount += projection.ignoredOtherHeadCount;
    totalIgnoredUnrelatedWorkflowCount += projection.ignoredUnrelatedWorkflowCount;
    totalDeduplicatedCount += projection.deduplicatedCount;
  }

  const workflowsByHead = projections.map(
    (projection) =>
      new Map<string, PipelineWorkflowHistory>(
        projection.workflows.map((workflow) => [workflow.workflowId, workflow]),
      ),
  );

  const allStreaks: PipelinePendingStreak[] = [];
  const workflows: PipelineWorkflowPendingSummary[] = workflowIds!.map((workflowId) => {
    const observations: PipelinePendingObservation[] = projections.map((projection, headIndex) => {
      const workflow = workflowsByHead[headIndex]!.get(workflowId)!;
      const pendingRunIds = Object.freeze(
        workflow.runs.filter((run) => run.state === 'pending').map((run) => run.runId),
      );
      return Object.freeze({
        headIndex,
        headSha: projection.scope.headSha,
        state: classifyObservation(workflow, projection.truncated),
        projectionStatus: workflow.status,
        truncated: projection.truncated,
        pendingRunIds,
      });
    });

    const streaks = extractMaximalStreaks(workflowId, observations);
    allStreaks.push(...streaks);

    return Object.freeze({
      workflowId,
      uncertain: observations.some((observation) => observation.state === 'uncertain'),
      observations: Object.freeze(observations),
      streaks,
    });
  });

  return Object.freeze({
    repositoryId: repositoryId!,
    workflowIds: Object.freeze([...workflowIds!]),
    headShas: Object.freeze(headShas),
    uncertain: uncertainHeadShas.length > 0,
    uncertainHeadShas: Object.freeze(uncertainHeadShas),
    totalIgnoredOtherHeadCount,
    totalIgnoredUnrelatedWorkflowCount,
    totalDeduplicatedCount,
    workflows: Object.freeze(workflows),
    streaks: Object.freeze(allStreaks),
  });
}
