import {
  PIPELINE_RUN_HISTORY_MAX_WORKFLOWS,
  PipelineRunHistoryError,
  type PipelineRunHistoryProjection,
  type PipelineRunScope,
} from './pipeline-run-history.js';
import {
  readPipelineRunHistoryPages,
  type PipelineRunHistoryPage,
} from './pipeline-history-pages.js';
import { unsafeCharacters } from './sarif.js';

const MAX_WORKFLOW_ID_LENGTH = 256;

/** Trusted repository, pull request, and head SHA supplied by the caller. */
export interface PipelineRunTarget extends PipelineRunScope {
  readonly pullNumber: number;
}

export interface PipelineHistoryRefreshRequest {
  readonly target: PipelineRunTarget;
  readonly workflowIds: readonly string[];
  readonly readCurrentTarget: () => Promise<PipelineRunTarget>;
  readonly readPage: (cursor: string | null) => Promise<PipelineRunHistoryPage>;
}

export type PipelineHistoryRefreshReason =
  'initial_mismatch' | 'initial_read_failed' | 'final_mismatch' | 'final_read_failed';

export interface PipelineHistoryRefreshStableResult {
  readonly outcome: 'stable';
  readonly target: PipelineRunTarget;
  readonly observedTarget: PipelineRunTarget;
  readonly projection: PipelineRunHistoryProjection;
}

export interface PipelineHistoryRefreshWithheldResult {
  readonly outcome: 'withheld';
  readonly reason: PipelineHistoryRefreshReason;
  readonly target: PipelineRunTarget;
  readonly observedTarget: PipelineRunTarget | null;
  readonly projection: null;
}

export type PipelineHistoryRefreshResult =
  PipelineHistoryRefreshStableResult | PipelineHistoryRefreshWithheldResult;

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

function parseTarget(value: unknown): PipelineRunTarget {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PipelineRunHistoryError('invalid_scope');
  }
  const candidate = value as Record<string, unknown>;
  if (
    !isPositiveSafeInt(candidate.repositoryId) ||
    !isPositiveSafeInt(candidate.pullNumber) ||
    !isValidHeadSha(candidate.headSha)
  ) {
    throw new PipelineRunHistoryError('invalid_scope');
  }
  return Object.freeze({
    repositoryId: candidate.repositoryId,
    pullNumber: candidate.pullNumber,
    headSha: candidate.headSha,
  });
}

function snapshotWorkflowIds(value: unknown): readonly string[] {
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
  return Object.freeze([...unique].sort());
}

function targetsEqual(left: PipelineRunTarget, right: PipelineRunTarget): boolean {
  return (
    left.repositoryId === right.repositoryId &&
    left.pullNumber === right.pullNumber &&
    left.headSha === right.headSha
  );
}

function withhold(
  reason: PipelineHistoryRefreshReason,
  target: PipelineRunTarget,
  observedTarget: PipelineRunTarget | null,
): PipelineHistoryRefreshWithheldResult {
  return Object.freeze({
    outcome: 'withheld',
    reason,
    target,
    observedTarget,
    projection: null,
  });
}

async function observeTarget(
  readCurrentTarget: () => Promise<PipelineRunTarget>,
): Promise<PipelineRunTarget | null> {
  try {
    return parseTarget(await readCurrentTarget());
  } catch {
    return null;
  }
}

/**
 * Brackets `readPipelineRunHistoryPages` with injected before-and-after
 * observations of the current repository, pull request, and head SHA.
 *
 * The request target, expected workflow roster, and reader callbacks are
 * snapshotted before awaiting anything. Page collection is skipped on an
 * initial mismatch or read failure, and all attempt details are withheld if
 * the final observation fails or differs from the requested target.
 *
 * This module is internal, offline, and separate from scanner execution and
 * publication.
 */
export async function readRefreshedPipelineRunHistory(
  request: PipelineHistoryRefreshRequest,
): Promise<PipelineHistoryRefreshResult> {
  if (
    !request ||
    typeof request !== 'object' ||
    Array.isArray(request) ||
    typeof request.readCurrentTarget !== 'function' ||
    typeof request.readPage !== 'function'
  ) {
    throw new PipelineRunHistoryError('invalid_input');
  }

  const target = parseTarget(request.target);
  const scope: PipelineRunScope = Object.freeze({
    repositoryId: target.repositoryId,
    headSha: target.headSha,
  });
  const workflowIds = snapshotWorkflowIds(request.workflowIds);
  const readCurrentTarget = request.readCurrentTarget;
  const readPage = request.readPage;

  const initialTarget = await observeTarget(readCurrentTarget);
  if (initialTarget === null) {
    return withhold('initial_read_failed', target, null);
  }
  if (!targetsEqual(target, initialTarget)) {
    return withhold('initial_mismatch', target, initialTarget);
  }

  const projection = await readPipelineRunHistoryPages({
    scope,
    workflowIds,
    readPage,
  });

  const finalTarget = await observeTarget(readCurrentTarget);
  if (finalTarget === null) {
    return withhold('final_read_failed', target, null);
  }
  if (!targetsEqual(target, finalTarget)) {
    return withhold('final_mismatch', target, finalTarget);
  }

  return Object.freeze({
    outcome: 'stable',
    target,
    observedTarget: finalTarget,
    projection,
  });
}
