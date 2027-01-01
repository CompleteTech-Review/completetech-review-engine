import {
  PipelineRunHistoryError,
  projectPipelineRunHistory,
  type PipelineRunAttempt,
  type PipelineRunConclusion,
  type PipelineRunHistoryRequest,
  type PipelineRunHistoryStatus,
  type PipelineRunProjection,
  type PipelineRunScope,
  type PipelineWorkflowHistory,
} from './pipeline-run-history.js';
import { unsafeCharacters } from './sarif.js';

export const PIPELINE_CANCEL_REPLACEMENT_MAX_LINKS = 500;
export const PIPELINE_CANCEL_REPLACEMENT_MAX_CHAIN_LENGTH = 64;
const MAX_WORKFLOW_ID_LENGTH = 256;

export type PipelineCancelReplacementOutcome =
  | 'completed_success'
  | 'completed_unsuccessful'
  | 'pending_successor'
  | 'no_known_successor'
  | 'unresolved';

export type PipelineCancelReplacementUnresolvedReason =
  'truncated_history' | 'dangling_link' | 'fork' | 'cycle' | 'chain_limit_exceeded';

export type PipelineWorkflowCancelReplacementStatus =
  'no_runs' | 'no_cancellations' | 'replaced' | 'unreplaced' | 'unresolved';

export type PipelineCancelReplacementReportStatus = 'clear' | 'unreplaced' | 'unresolved';

/**
 * Explicit caller-confirmed replacement link between two distinct runs within
 * one repository, head SHA, and expected workflow.
 *
 * Numeric run IDs never imply ordering or replacement; links must be supplied
 * explicitly by the caller's trusted boundary.
 */
export interface PipelineRunReplacementLink extends PipelineRunScope {
  readonly workflowId: string;
  readonly replacedRunId: number;
  readonly replacementRunId: number;
}

export interface PipelineCancelReplacementRequest extends PipelineRunHistoryRequest {
  /** Explicit caller-confirmed replacement links between distinct runs. */
  readonly replacementLinks?: readonly PipelineRunReplacementLink[];
}

export interface PipelineReplacementRunEvidence {
  readonly workflowId: string;
  readonly runId: number;
  readonly state: 'pending' | 'completed';
  readonly conclusion: PipelineRunConclusion | null;
  readonly latestAttempt: PipelineRunAttempt;
}

export interface PipelineCancelledRunReplacement {
  readonly workflowId: string;
  readonly runId: number;
  readonly latestAttempt: PipelineRunAttempt;
  readonly outcome: PipelineCancelReplacementOutcome;
  readonly unresolvedReason: PipelineCancelReplacementUnresolvedReason | null;
  readonly chainRunIds: readonly number[];
  readonly terminalRun: PipelineReplacementRunEvidence | null;
}

export interface PipelineWorkflowCancelReplacement {
  readonly workflowId: string;
  readonly historyStatus: PipelineRunHistoryStatus;
  readonly status: PipelineWorkflowCancelReplacementStatus;
  readonly hasUnreplacedCancellation: boolean;
  readonly hasUnresolvedCancellation: boolean;
  readonly cancelledRuns: readonly PipelineCancelledRunReplacement[];
}

export interface PipelineCancelReplacementReport {
  readonly evidenceMode: 'static_context';
  readonly scope: PipelineRunScope;
  readonly historyStatus: PipelineRunHistoryStatus;
  readonly truncated: boolean;
  readonly status: PipelineCancelReplacementReportStatus;
  readonly unreplacedWorkflowIds: readonly string[];
  readonly unresolvedWorkflowIds: readonly string[];
  readonly workflows: readonly PipelineWorkflowCancelReplacement[];
  readonly deduplicatedRecordCount: number;
  readonly ignoredOtherHeadRecordCount: number;
  readonly ignoredUnrelatedWorkflowRecordCount: number;
  readonly deduplicatedLinkCount: number;
  readonly ignoredOtherHeadLinkCount: number;
  readonly ignoredUnrelatedWorkflowLinkCount: number;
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

function parseLinkScope(value: unknown): PipelineRunScope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PipelineRunHistoryError('invalid_scope');
  }
  const candidate = value as Record<string, unknown>;
  const repositoryId = candidate.repositoryId;
  const headSha = candidate.headSha;
  if (!isPositiveSafeInt(repositoryId) || !isValidHeadSha(headSha)) {
    throw new PipelineRunHistoryError('invalid_scope');
  }
  return { repositoryId, headSha };
}

function toRunEvidence(run: PipelineRunProjection): PipelineReplacementRunEvidence {
  return Object.freeze({
    workflowId: run.workflowId,
    runId: run.runId,
    state: run.state,
    conclusion: run.conclusion,
    latestAttempt: Object.freeze({ ...run.latestAttempt }),
  });
}

function parseReplacementLinks(
  rawLinks: unknown,
  scope: PipelineRunScope,
  expectedWorkflows: ReadonlySet<string>,
): {
  readonly outgoingByWorkflow: Map<string, Map<number, number[]>>;
  readonly deduplicatedLinkCount: number;
  readonly ignoredOtherHeadLinkCount: number;
  readonly ignoredUnrelatedWorkflowLinkCount: number;
} {
  if (rawLinks === undefined) {
    return {
      outgoingByWorkflow: new Map(),
      deduplicatedLinkCount: 0,
      ignoredOtherHeadLinkCount: 0,
      ignoredUnrelatedWorkflowLinkCount: 0,
    };
  }
  if (!Array.isArray(rawLinks)) {
    throw new PipelineRunHistoryError('invalid_input');
  }
  if (rawLinks.length > PIPELINE_CANCEL_REPLACEMENT_MAX_LINKS) {
    throw new PipelineRunHistoryError('size_limit');
  }

  let deduplicatedLinkCount = 0;
  let ignoredOtherHeadLinkCount = 0;
  let ignoredUnrelatedWorkflowLinkCount = 0;

  const seenByWorkflow = new Map<string, Map<number, Set<number>>>();

  for (const raw of rawLinks) {
    const linkScope = parseLinkScope(raw);
    const candidate = raw as Record<string, unknown>;
    const workflowId = candidate.workflowId;
    const replacedRunId = candidate.replacedRunId;
    const replacementRunId = candidate.replacementRunId;

    if (linkScope.repositoryId !== scope.repositoryId) {
      throw new PipelineRunHistoryError('invalid_scope');
    }
    if (
      !isValidWorkflowId(workflowId) ||
      !isPositiveSafeInt(replacedRunId) ||
      !isPositiveSafeInt(replacementRunId) ||
      replacedRunId === replacementRunId
    ) {
      throw new PipelineRunHistoryError('invalid_input');
    }

    if (linkScope.headSha !== scope.headSha) {
      ignoredOtherHeadLinkCount += 1;
      continue;
    }
    if (!expectedWorkflows.has(workflowId)) {
      ignoredUnrelatedWorkflowLinkCount += 1;
      continue;
    }

    let workflowLinks = seenByWorkflow.get(workflowId);
    if (!workflowLinks) {
      workflowLinks = new Map<number, Set<number>>();
      seenByWorkflow.set(workflowId, workflowLinks);
    }

    let targets = workflowLinks.get(replacedRunId);
    if (!targets) {
      targets = new Set<number>();
      workflowLinks.set(replacedRunId, targets);
    }

    if (targets.has(replacementRunId)) {
      deduplicatedLinkCount += 1;
      continue;
    }
    targets.add(replacementRunId);
  }

  const outgoingByWorkflow = new Map<string, Map<number, number[]>>();
  for (const [workflowId, workflowLinks] of seenByWorkflow) {
    const sortedLinks = new Map<number, number[]>();
    for (const [replacedRunId, targets] of workflowLinks) {
      sortedLinks.set(
        replacedRunId,
        [...targets].sort((left, right) => left - right),
      );
    }
    outgoingByWorkflow.set(workflowId, sortedLinks);
  }

  return {
    outgoingByWorkflow,
    deduplicatedLinkCount,
    ignoredOtherHeadLinkCount,
    ignoredUnrelatedWorkflowLinkCount,
  };
}

function traceCancelledRun(
  cancelledRun: PipelineRunProjection,
  runsById: ReadonlyMap<number, PipelineRunProjection>,
  outgoing: ReadonlyMap<number, readonly number[]> | undefined,
  truncated: boolean,
): PipelineCancelledRunReplacement {
  const chainRunIds: number[] = [cancelledRun.runId];
  const visited = new Set<number>([cancelledRun.runId]);
  let currentRun: PipelineRunProjection = cancelledRun;
  let observedOutcome: PipelineCancelReplacementOutcome;
  let observedUnresolvedReason: PipelineCancelReplacementUnresolvedReason | null = null;
  let terminalRun: PipelineReplacementRunEvidence | null = null;

  while (true) {
    const targets = outgoing?.get(currentRun.runId);
    if (!targets || targets.length === 0) {
      if (currentRun.runId === cancelledRun.runId) {
        observedOutcome = 'no_known_successor';
      } else {
        terminalRun = toRunEvidence(currentRun);
        if (currentRun.state === 'pending') {
          observedOutcome = 'pending_successor';
        } else if (currentRun.conclusion === 'success') {
          observedOutcome = 'completed_success';
        } else {
          observedOutcome = 'completed_unsuccessful';
        }
      }
      break;
    }

    if (targets.length > 1) {
      observedOutcome = 'unresolved';
      observedUnresolvedReason = 'fork';
      break;
    }

    const nextRunId = targets[0]!;
    if (visited.has(nextRunId)) {
      chainRunIds.push(nextRunId);
      observedOutcome = 'unresolved';
      observedUnresolvedReason = 'cycle';
      break;
    }

    const nextRun = runsById.get(nextRunId);
    if (!nextRun) {
      observedOutcome = 'unresolved';
      observedUnresolvedReason = 'dangling_link';
      break;
    }

    if (chainRunIds.length > PIPELINE_CANCEL_REPLACEMENT_MAX_CHAIN_LENGTH) {
      observedOutcome = 'unresolved';
      observedUnresolvedReason = 'chain_limit_exceeded';
      break;
    }

    chainRunIds.push(nextRunId);
    visited.add(nextRunId);
    currentRun = nextRun;
  }

  const outcome: PipelineCancelReplacementOutcome = truncated ? 'unresolved' : observedOutcome;
  const unresolvedReason: PipelineCancelReplacementUnresolvedReason | null = truncated
    ? 'truncated_history'
    : observedUnresolvedReason;

  return Object.freeze({
    workflowId: cancelledRun.workflowId,
    runId: cancelledRun.runId,
    latestAttempt: Object.freeze({ ...cancelledRun.latestAttempt }),
    outcome,
    unresolvedReason,
    chainRunIds: Object.freeze(chainRunIds),
    terminalRun,
  });
}

function evaluateWorkflow(
  workflow: PipelineWorkflowHistory,
  outgoing: ReadonlyMap<number, readonly number[]> | undefined,
  truncated: boolean,
): PipelineWorkflowCancelReplacement {
  const runsById = new Map<number, PipelineRunProjection>();
  for (const run of workflow.runs) {
    runsById.set(run.runId, run);
  }

  const cancelledRuns = Object.freeze(
    workflow.runs
      .filter((run) => run.state === 'completed' && run.conclusion === 'cancelled')
      .map((run) => traceCancelledRun(run, runsById, outgoing, truncated)),
  );

  const hasUnresolvedCancellation = cancelledRuns.some((entry) => entry.outcome === 'unresolved');
  const hasUnreplacedCancellation = cancelledRuns.some(
    (entry) =>
      entry.outcome === 'no_known_successor' ||
      entry.outcome === 'completed_unsuccessful' ||
      entry.outcome === 'pending_successor',
  );

  let status: PipelineWorkflowCancelReplacementStatus;
  if (truncated || hasUnresolvedCancellation) {
    status = 'unresolved';
  } else if (workflow.runs.length === 0) {
    status = 'no_runs';
  } else if (cancelledRuns.length === 0) {
    status = 'no_cancellations';
  } else if (hasUnreplacedCancellation) {
    status = 'unreplaced';
  } else {
    status = 'replaced';
  }

  return Object.freeze({
    workflowId: workflow.workflowId,
    historyStatus: workflow.status,
    status,
    hasUnreplacedCancellation,
    hasUnresolvedCancellation,
    cancelledRuns,
  });
}

/**
 * Identifies expected workflows where a cancelled run lacks an observed successful
 * replacement on the reviewed head.
 *
 * Starts from {@link projectPipelineRunHistory} and follows only explicit
 * caller-confirmed replacement links between distinct runs within one repository,
 * head SHA, and expected workflow. Numeric run IDs never imply chronology, and
 * retries within the same run are never merged with another run.
 *
 * This internal helper emits static review context only and performs no GitHub
 * Actions access, log reads, workflow execution, or reproduction claims.
 */
export function assessPipelineCancelReplacements(
  request: PipelineCancelReplacementRequest,
): PipelineCancelReplacementReport {
  const projection = projectPipelineRunHistory({
    scope: request.scope,
    workflowIds: request.workflowIds,
    records: request.records,
    ...(request.truncated !== undefined ? { truncated: request.truncated } : {}),
  });

  const expectedWorkflows = new Set(projection.workflows.map((workflow) => workflow.workflowId));
  const {
    outgoingByWorkflow,
    deduplicatedLinkCount,
    ignoredOtherHeadLinkCount,
    ignoredUnrelatedWorkflowLinkCount,
  } = parseReplacementLinks(request.replacementLinks, projection.scope, expectedWorkflows);

  const workflows = Object.freeze(
    projection.workflows.map((workflow) =>
      evaluateWorkflow(workflow, outgoingByWorkflow.get(workflow.workflowId), projection.truncated),
    ),
  );

  const unreplacedWorkflowIds = Object.freeze(
    workflows
      .filter((workflow) => workflow.hasUnreplacedCancellation)
      .map((workflow) => workflow.workflowId),
  );

  const unresolvedWorkflowIds = Object.freeze(
    workflows
      .filter((workflow) => workflow.status === 'unresolved')
      .map((workflow) => workflow.workflowId),
  );

  let status: PipelineCancelReplacementReportStatus;
  if (projection.truncated || workflows.some((workflow) => workflow.hasUnresolvedCancellation)) {
    status = 'unresolved';
  } else if (workflows.some((workflow) => workflow.hasUnreplacedCancellation)) {
    status = 'unreplaced';
  } else {
    status = 'clear';
  }

  return Object.freeze({
    evidenceMode: 'static_context',
    scope: projection.scope,
    historyStatus: projection.status,
    truncated: projection.truncated,
    status,
    unreplacedWorkflowIds,
    unresolvedWorkflowIds,
    workflows,
    deduplicatedRecordCount: projection.deduplicatedCount,
    ignoredOtherHeadRecordCount: projection.ignoredOtherHeadCount,
    ignoredUnrelatedWorkflowRecordCount: projection.ignoredUnrelatedWorkflowCount,
    deduplicatedLinkCount,
    ignoredOtherHeadLinkCount,
    ignoredUnrelatedWorkflowLinkCount,
  });
}
