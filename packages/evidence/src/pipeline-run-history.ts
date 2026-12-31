import { unsafeCharacters } from './sarif.js';

export const PIPELINE_RUN_HISTORY_MAX_RECORDS = 500;
export const PIPELINE_RUN_HISTORY_MAX_WORKFLOWS = 64;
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

export type PipelineRunStatus =
  'queued' | 'in_progress' | 'waiting' | 'requested' | 'pending' | 'completed';

export type PipelineRunConclusion =
  | 'success'
  | 'failure'
  | 'cancelled'
  | 'skipped'
  | 'timed_out'
  | 'action_required'
  | 'neutral'
  | 'stale'
  | 'startup_failure';

export type PipelineRunHistoryStatus = 'missing' | 'incomplete' | 'pending' | 'completed';

export type PipelineRunHistoryErrorReason =
  'invalid_input' | 'size_limit' | 'invalid_scope' | 'conflicting_duplicate';

export class PipelineRunHistoryError extends Error {
  constructor(readonly reason: PipelineRunHistoryErrorReason) {
    super(`Pipeline run history ${reason}`);
    this.name = 'PipelineRunHistoryError';
  }
}

/** Trusted repository and head supplied by the caller's authorization boundary. */
export interface PipelineRunScope {
  readonly repositoryId: number;
  readonly headSha: string;
}

/** Normalized Actions run attempt record supplied offline by the caller. */
export interface PipelineRunHistoryRecord extends PipelineRunScope {
  readonly workflowId: string;
  readonly runId: number;
  readonly attempt: number;
  readonly status: PipelineRunStatus;
  readonly conclusion: PipelineRunConclusion | null;
}

export interface PipelineRunHistoryRequest {
  readonly scope: PipelineRunScope;
  /** Expected workflow identities for this head. */
  readonly workflowIds: readonly string[];
  readonly records: readonly PipelineRunHistoryRecord[];
  /** True when the caller knows the supplied history was cut short. */
  readonly truncated?: boolean;
}

export interface PipelineRunAttempt {
  readonly attempt: number;
  readonly status: PipelineRunStatus;
  readonly conclusion: PipelineRunConclusion | null;
}

export interface PipelineRunProjection {
  readonly workflowId: string;
  readonly runId: number;
  readonly state: 'pending' | 'completed';
  readonly conclusion: PipelineRunConclusion | null;
  readonly latestAttempt: PipelineRunAttempt;
  readonly attempts: readonly PipelineRunAttempt[];
}

export interface PipelineWorkflowHistory {
  readonly workflowId: string;
  readonly status: PipelineRunHistoryStatus;
  readonly runs: readonly PipelineRunProjection[];
}

export interface PipelineRunHistoryProjection {
  readonly status: PipelineRunHistoryStatus;
  readonly scope: PipelineRunScope;
  readonly truncated: boolean;
  readonly workflows: readonly PipelineWorkflowHistory[];
  readonly deduplicatedCount: number;
  readonly ignoredOtherHeadCount: number;
  readonly ignoredUnrelatedWorkflowCount: number;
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
    throw new PipelineRunHistoryError('invalid_scope');
  }
  const candidate = value as Record<string, unknown>;
  const repositoryId = candidate.repositoryId;
  const headSha = candidate.headSha;
  if (!isPositiveSafeInt(repositoryId) || !isValidHeadSha(headSha)) {
    throw new PipelineRunHistoryError('invalid_scope');
  }
  return Object.freeze({
    repositoryId,
    headSha,
  });
}

function parseWorkflowIds(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > PIPELINE_RUN_HISTORY_MAX_WORKFLOWS
  ) {
    throw new PipelineRunHistoryError('invalid_input');
  }
  const unique = new Set<string>();
  for (const item of value) {
    if (!isValidWorkflowId(item) || unique.has(item)) {
      throw new PipelineRunHistoryError('invalid_input');
    }
    unique.add(item);
  }
  return [...unique].sort();
}

function parseStatusAndConclusion(
  status: unknown,
  conclusion: unknown,
): { status: PipelineRunStatus; conclusion: PipelineRunConclusion | null } {
  if (typeof status !== 'string' || !RUN_STATUSES.has(status as PipelineRunStatus)) {
    throw new PipelineRunHistoryError('invalid_input');
  }
  const typedStatus = status as PipelineRunStatus;
  if (typedStatus === 'completed') {
    if (
      typeof conclusion !== 'string' ||
      !RUN_CONCLUSIONS.has(conclusion as PipelineRunConclusion)
    ) {
      throw new PipelineRunHistoryError('invalid_input');
    }
    return { status: typedStatus, conclusion: conclusion as PipelineRunConclusion };
  }
  if (conclusion !== null) {
    throw new PipelineRunHistoryError('invalid_input');
  }
  return { status: typedStatus, conclusion: null };
}

/**
 * Builds a bounded, offline projection of caller-authorized Actions run history.
 *
 * This module does not fetch network data, read raw logs, execute workflows, publish
 * results, or upgrade recorded run status into reproduced evidence.
 */
export function projectPipelineRunHistory(
  request: PipelineRunHistoryRequest,
): PipelineRunHistoryProjection {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new PipelineRunHistoryError('invalid_input');
  }
  const scope = parseScope(request.scope);
  const workflowIds = parseWorkflowIds(request.workflowIds);
  const expectedWorkflows = new Set(workflowIds);

  if (request.truncated !== undefined && typeof request.truncated !== 'boolean') {
    throw new PipelineRunHistoryError('invalid_input');
  }
  const truncated = request.truncated ?? false;

  if (!Array.isArray(request.records)) {
    throw new PipelineRunHistoryError('invalid_input');
  }
  if (request.records.length > PIPELINE_RUN_HISTORY_MAX_RECORDS) {
    throw new PipelineRunHistoryError('size_limit');
  }

  let deduplicatedCount = 0;
  let ignoredOtherHeadCount = 0;
  let ignoredUnrelatedWorkflowCount = 0;

  const runWorkflow = new Map<number, string>();
  const runAttempts = new Map<number, Map<number, PipelineRunAttempt>>();

  for (const raw of request.records) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new PipelineRunHistoryError('invalid_scope');
    }
    const candidate = raw as unknown as Record<string, unknown>;
    const recordScope = parseScope(raw);
    const workflowId = candidate.workflowId;
    const runId = candidate.runId;
    const attempt = candidate.attempt;
    const recordStatus = candidate.status;
    const recordConclusion = candidate.conclusion;
    if (recordScope.repositoryId !== scope.repositoryId) {
      throw new PipelineRunHistoryError('invalid_scope');
    }
    if (
      !isValidWorkflowId(workflowId) ||
      !isPositiveSafeInt(runId) ||
      !isPositiveSafeInt(attempt)
    ) {
      throw new PipelineRunHistoryError('invalid_input');
    }
    const { status, conclusion } = parseStatusAndConclusion(recordStatus, recordConclusion);

    if (recordScope.headSha !== scope.headSha) {
      ignoredOtherHeadCount += 1;
      continue;
    }
    if (!expectedWorkflows.has(workflowId)) {
      ignoredUnrelatedWorkflowCount += 1;
      continue;
    }

    const existingWorkflow = runWorkflow.get(runId);
    if (existingWorkflow !== undefined && existingWorkflow !== workflowId) {
      throw new PipelineRunHistoryError('conflicting_duplicate');
    }
    runWorkflow.set(runId, workflowId);

    let attempts = runAttempts.get(runId);
    if (!attempts) {
      attempts = new Map<number, PipelineRunAttempt>();
      runAttempts.set(runId, attempts);
    }

    const existingAttempt = attempts.get(attempt);
    if (existingAttempt) {
      if (existingAttempt.status !== status || existingAttempt.conclusion !== conclusion) {
        throw new PipelineRunHistoryError('conflicting_duplicate');
      }
      deduplicatedCount += 1;
      continue;
    }

    attempts.set(
      attempt,
      Object.freeze({
        attempt,
        status,
        conclusion,
      }),
    );
  }

  const runsByWorkflow = new Map<string, PipelineRunProjection[]>();
  for (const workflowId of workflowIds) {
    runsByWorkflow.set(workflowId, []);
  }

  for (const [runId, attemptsMap] of runAttempts) {
    const workflowId = runWorkflow.get(runId)!;
    const attempts = Object.freeze(
      [...attemptsMap.values()].sort((left, right) => left.attempt - right.attempt),
    );
    const latestAttempt = attempts[attempts.length - 1]!;
    const state = latestAttempt.status === 'completed' ? 'completed' : 'pending';
    runsByWorkflow.get(workflowId)!.push(
      Object.freeze({
        workflowId,
        runId,
        state,
        conclusion: state === 'completed' ? latestAttempt.conclusion : null,
        latestAttempt,
        attempts,
      }),
    );
  }

  const workflows: PipelineWorkflowHistory[] = workflowIds.map((workflowId) => {
    const runs = Object.freeze(
      runsByWorkflow.get(workflowId)!.sort((left, right) => left.runId - right.runId),
    );
    let workflowStatus: PipelineRunHistoryStatus;
    if (truncated) {
      workflowStatus = 'incomplete';
    } else if (runs.length === 0) {
      workflowStatus = 'missing';
    } else if (runs.some((run) => run.state === 'pending')) {
      workflowStatus = 'pending';
    } else {
      workflowStatus = 'completed';
    }
    return Object.freeze({
      workflowId,
      status: workflowStatus,
      runs,
    });
  });

  let status: PipelineRunHistoryStatus;
  if (truncated) {
    status = 'incomplete';
  } else if (workflows.every((workflow) => workflow.runs.length === 0)) {
    status = 'missing';
  } else if (workflows.some((workflow) => workflow.runs.length === 0)) {
    status = 'incomplete';
  } else if (workflows.some((workflow) => workflow.status === 'pending')) {
    status = 'pending';
  } else {
    status = 'completed';
  }

  return Object.freeze({
    status,
    scope,
    truncated,
    workflows: Object.freeze(workflows),
    deduplicatedCount,
    ignoredOtherHeadCount,
    ignoredUnrelatedWorkflowCount,
  });
}
