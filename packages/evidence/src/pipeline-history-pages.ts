import {
  PIPELINE_RUN_HISTORY_MAX_RECORDS,
  PipelineRunHistoryError,
  projectPipelineRunHistory,
  type PipelineRunHistoryProjection,
  type PipelineRunHistoryRecord,
  type PipelineRunScope,
} from './pipeline-run-history.js';

/** Maximum reader calls, including the initial page. */
export const PIPELINE_RUN_HISTORY_MAX_PAGES = 100;

/** One caller-normalized page. `complete` explicitly confirms the terminal page. */
export interface PipelineRunHistoryPage {
  readonly scope: PipelineRunScope;
  readonly records: readonly PipelineRunHistoryRecord[];
  readonly nextCursor: string | null;
  readonly complete: boolean;
}

export interface PipelineRunHistoryPagesRequest {
  readonly scope: PipelineRunScope;
  readonly workflowIds: readonly string[];
  readonly readPage: (cursor: string | null) => Promise<PipelineRunHistoryPage>;
}

function snapshotPage(
  page: PipelineRunHistoryPage,
  requestedScope: PipelineRunScope,
  remainingRecords: number,
): { records: PipelineRunHistoryRecord[]; nextCursor: string | null; complete: boolean } {
  if (!page || typeof page !== 'object' || Array.isArray(page)) {
    throw new PipelineRunHistoryError('invalid_input');
  }
  const pageScope = page.scope;
  if (
    !pageScope ||
    typeof pageScope !== 'object' ||
    Array.isArray(pageScope) ||
    pageScope.repositoryId !== requestedScope.repositoryId ||
    pageScope.headSha !== requestedScope.headSha
  ) {
    throw new PipelineRunHistoryError('invalid_scope');
  }
  const pageRecords = page.records;
  const nextCursor = page.nextCursor;
  const complete = page.complete;
  if (
    !Array.isArray(pageRecords) ||
    (nextCursor !== null && (typeof nextCursor !== 'string' || nextCursor.length === 0)) ||
    typeof complete !== 'boolean'
  ) {
    throw new PipelineRunHistoryError('invalid_input');
  }
  if (pageRecords.length > remainingRecords) {
    throw new PipelineRunHistoryError('size_limit');
  }

  // Copy both the array and each normalized record before another reader call can reuse them.
  return {
    records: pageRecords.map((record) => ({ ...record })),
    nextCursor,
    complete,
  };
}

function captureScope(value: unknown): PipelineRunScope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PipelineRunHistoryError('invalid_scope');
  }
  const candidate = value as Record<string, unknown>;
  return Object.freeze({
    repositoryId: candidate.repositoryId as number,
    headSha: candidate.headSha as string,
  });
}

function captureWorkflowIds(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    throw new PipelineRunHistoryError('invalid_input');
  }
  return Object.freeze([...value]);
}

/**
 * Reads caller-supplied normalized pages and projects them through the existing
 * bounded attempt, scope, validation and duplicate rules. Reader failures and
 * ambiguous pagination produce an incomplete projection.
 */
export async function readPipelineRunHistoryPages(
  request: PipelineRunHistoryPagesRequest,
): Promise<PipelineRunHistoryProjection> {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new PipelineRunHistoryError('invalid_input');
  }
  const readPage = request.readPage;
  if (typeof readPage !== 'function') {
    throw new PipelineRunHistoryError('invalid_input');
  }
  const scope = captureScope(request.scope);
  const workflowIds = captureWorkflowIds(request.workflowIds);

  const records: PipelineRunHistoryRecord[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | null = null;
  let complete = false;

  for (let pagesRead = 0; pagesRead < PIPELINE_RUN_HISTORY_MAX_PAGES; pagesRead += 1) {
    let rawPage: PipelineRunHistoryPage;
    try {
      rawPage = await readPage.call(request, cursor);
    } catch {
      break;
    }

    const snapshot = snapshotPage(
      rawPage,
      scope,
      PIPELINE_RUN_HISTORY_MAX_RECORDS - records.length,
    );
    records.push(...snapshot.records);

    if (snapshot.complete) {
      complete = snapshot.nextCursor === null;
      break;
    }
    if (snapshot.nextCursor === null || seenCursors.has(snapshot.nextCursor)) {
      break;
    }
    seenCursors.add(snapshot.nextCursor);
    cursor = snapshot.nextCursor;
  }

  return projectPipelineRunHistory({
    scope,
    workflowIds,
    records,
    truncated: !complete,
  });
}
