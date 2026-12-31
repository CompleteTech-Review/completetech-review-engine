import {
  PipelineRunHistoryError,
  projectPipelineRunHistory,
  type PipelineRunConclusion,
  type PipelineRunHistoryProjection,
  type PipelineRunHistoryRequest,
  type PipelineRunHistoryStatus,
  type PipelineRunStatus,
  type PipelineWorkflowHistory,
} from './pipeline-run-history.js';

interface RunSource {
  readonly runId: number;
  readonly attempt: number;
}

interface PendingRun extends RunSource {
  readonly status: Exclude<PipelineRunStatus, 'completed'>;
}

interface ConclusionGroup {
  readonly conclusion: PipelineRunConclusion;
  readonly runs: readonly RunSource[];
}

export interface PipelineWorkflowDivergence {
  readonly workflowId: string;
  readonly status: PipelineRunHistoryStatus;
  readonly assessment: 'divergent' | 'no_observed_divergence' | 'inconclusive';
  readonly conclusionGroups: readonly ConclusionGroup[];
  readonly pendingRuns: readonly PendingRun[];
}

export interface PipelineHeadOutcomeDivergence extends Omit<
  PipelineRunHistoryProjection,
  'workflows'
> {
  readonly evidenceCeiling: 'static_tool';
  readonly workflows: readonly PipelineWorkflowDivergence[];
  readonly divergentWorkflowIds: readonly string[];
}

function assessWorkflow(workflow: PipelineWorkflowHistory): PipelineWorkflowDivergence {
  const groups = new Map<PipelineRunConclusion, RunSource[]>();
  const pendingRuns: PendingRun[] = [];

  // The projector supplies one entry per run in numeric ID order.
  for (const { runId, latestAttempt } of workflow.runs) {
    const { attempt, status, conclusion } = latestAttempt;
    if (status !== 'completed') {
      pendingRuns.push(Object.freeze({ runId, attempt, status }));
      continue;
    }
    if (conclusion === null) throw new PipelineRunHistoryError('invalid_input');
    const sources = groups.get(conclusion) ?? [];
    sources.push(Object.freeze({ runId, attempt }));
    groups.set(conclusion, sources);
  }

  const conclusionGroups = [...groups.keys()]
    .sort()
    .map((conclusion) =>
      Object.freeze({ conclusion, runs: Object.freeze(groups.get(conclusion)!) }),
    );

  let assessment: PipelineWorkflowDivergence['assessment'] = 'inconclusive';
  if (workflow.status !== 'incomplete' && workflow.status !== 'missing') {
    if (groups.size > 1) {
      assessment = 'divergent';
    } else if (workflow.status === 'completed' && workflow.runs.length >= 2) {
      assessment = 'no_observed_divergence';
    }
  }

  return Object.freeze({
    workflowId: workflow.workflowId,
    status: workflow.status,
    assessment,
    conclusionGroups: Object.freeze(conclusionGroups),
    pendingRuns: Object.freeze(pendingRuns),
  });
}

/** Compare distinct runs on one caller-authorized head without inferring timing or cause. */
export function projectPipelineHeadOutcomeDivergence(
  request: PipelineRunHistoryRequest,
): PipelineHeadOutcomeDivergence {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new PipelineRunHistoryError('invalid_input');
  }
  const { scope, workflowIds, records, truncated = false } = request;
  const { workflows: histories, ...history } = projectPipelineRunHistory({
    scope,
    workflowIds,
    records,
    truncated,
  });
  const workflows = histories.map(assessWorkflow);
  const divergentWorkflowIds = workflows
    .filter((workflow) => workflow.assessment === 'divergent')
    .map((workflow) => workflow.workflowId);

  return Object.freeze({
    ...history,
    evidenceCeiling: 'static_tool',
    workflows: Object.freeze(workflows),
    divergentWorkflowIds: Object.freeze(divergentWorkflowIds),
  });
}
