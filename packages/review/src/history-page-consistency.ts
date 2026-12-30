import {
  readBoundResultHistory,
  type BoundResultHistoryReadResult,
  type BoundResultHistorySnapshot,
  type ResultHistoryBinding,
} from './result-history-reader.js';
import type { HistoricalResult } from './result-history.js';

const MAX_ALLOWED_PAGES = 10_000;
const MAX_REVISION_LENGTH = 256;
const MAX_CURSOR_LENGTH = 512;
const MAX_ID_LENGTH = 256;
const MAX_TOTAL_RESULTS = 100_000;

export interface ResultHistoryPageRequest {
  readonly binding: ResultHistoryBinding;
  readonly cursor: string | null;
}

export interface ResultHistoryPage {
  readonly binding: ResultHistoryBinding;
  readonly revision: string;
  readonly complete: boolean;
  readonly nextCursor?: string | null;
  readonly results: readonly HistoricalResult[];
}

export type ResultHistoryPageReader = (
  request: ResultHistoryPageRequest,
) => Promise<ResultHistoryPage>;

export interface PaginatedHistoryReaderOptions {
  /** Maximum number of pages that may be requested for a single snapshot read. */
  readonly maxPages: number;
  readonly readPage: ResultHistoryPageReader;
}

export interface ReadPaginatedResultHistoryInput {
  /** A binding already authorized by the caller. This function does not authorize it. */
  readonly binding: ResultHistoryBinding;
  readonly expectedHeadSha: string;
  readonly requiredAgents: readonly string[];
  readonly getCurrentHead: () => string;
  /** Maximum number of pages that may be requested for a single history read. */
  readonly maxPages: number;
  readonly readPage: ResultHistoryPageReader;
}

const isOpaqueToken = (value: unknown, maxLength: number): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= maxLength &&
  value.trim() === value &&
  !Array.from(value).some((char) => {
    const code = char.codePointAt(0)!;
    return code < 32 || (code >= 127 && code <= 159) || (code >= 0xd800 && code <= 0xdfff);
  });

const validBinding = (value: unknown): value is ResultHistoryBinding => {
  if (!value || typeof value !== 'object') return false;
  const binding = value as ResultHistoryBinding;
  return (
    typeof binding.tenantId === 'string' &&
    binding.tenantId.length > 0 &&
    Number.isSafeInteger(binding.repositoryId) &&
    binding.repositoryId > 0 &&
    Number.isSafeInteger(binding.pullRequestNumber) &&
    binding.pullRequestNumber > 0
  );
};

const copyBinding = (binding: ResultHistoryBinding): ResultHistoryBinding => ({
  tenantId: binding.tenantId,
  repositoryId: binding.repositoryId,
  pullRequestNumber: binding.pullRequestNumber,
});

const sameBinding = (left: ResultHistoryBinding, right: ResultHistoryBinding): boolean =>
  left.tenantId === right.tenantId &&
  left.repositoryId === right.repositoryId &&
  left.pullRequestNumber === right.pullRequestNumber;

const validPageBudget = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isSafeInteger(value) &&
  value >= 1 &&
  value <= MAX_ALLOWED_PAGES;

const readSnapshotBinding = (value: unknown): ResultHistoryBinding | null => {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Record<string, unknown>;
  const tenantId = candidate.tenantId;
  const repositoryId = candidate.repositoryId;
  const pullRequestNumber = candidate.pullRequestNumber;
  const copied = { tenantId, repositoryId, pullRequestNumber };
  return validBinding(copied) ? copied : null;
};

async function readPaginatedSnapshot(
  binding: ResultHistoryBinding,
  maxPages: number,
  readPage: ResultHistoryPageReader,
  shouldStopBetweenPages?: () => boolean,
): Promise<BoundResultHistorySnapshot> {
  if (!validBinding(binding)) {
    throw new Error('Invalid result history binding');
  }
  if (!validPageBudget(maxPages) || typeof readPage !== 'function') {
    throw new Error('Invalid paginated history reader options');
  }

  const capturedBinding = copyBinding(binding);
  const seenCursors = new Set<string>();
  const seenIds = new Set<string>();
  const results: HistoricalResult[] = [];
  let expectedRevision: string | null = null;
  let cursor: string | null = null;

  for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
    const rawPage = await readPage({
      binding: copyBinding(capturedBinding),
      cursor,
    });

    if (!rawPage || typeof rawPage !== 'object') {
      throw new Error('Invalid result history page');
    }

    const pageBinding = readSnapshotBinding(rawPage.binding);
    if (!pageBinding) {
      throw new Error('Invalid result history page binding');
    }
    if (!sameBinding(capturedBinding, pageBinding)) {
      return { binding: pageBinding, complete: false, results: [] };
    }

    const revision = rawPage.revision;
    if (!isOpaqueToken(revision, MAX_REVISION_LENGTH)) {
      throw new Error('Invalid result history inventory revision');
    }
    if (expectedRevision === null) {
      expectedRevision = revision;
    } else if (revision !== expectedRevision) {
      throw new Error('Result history inventory revision changed');
    }

    const complete = rawPage.complete;
    if (typeof complete !== 'boolean') {
      throw new Error('Invalid result history page completion flag');
    }

    const nextCursor = rawPage.nextCursor;
    const hasNext = nextCursor !== undefined && nextCursor !== null;
    if (hasNext && !isOpaqueToken(nextCursor, MAX_CURSOR_LENGTH)) {
      throw new Error('Invalid result history cursor');
    }

    const rawResults = rawPage.results;
    if (!Array.isArray(rawResults)) {
      throw new Error('Invalid result history page results');
    }

    // Snapshot every row synchronously by index before any further async read can reuse buffers.
    for (let rowIndex = 0; rowIndex < rawResults.length; rowIndex += 1) {
      const rawRow = rawResults[rowIndex];
      if (!rawRow || typeof rawRow !== 'object') {
        throw new Error('Invalid result history row');
      }
      const id = rawRow.id;
      const agentId = rawRow.agentId;
      const headSha = rawRow.headSha;
      const outcome = rawRow.outcome;
      if (!isOpaqueToken(id, MAX_ID_LENGTH)) {
        throw new Error('Invalid result identity');
      }
      if (seenIds.has(id)) {
        throw new Error('Duplicate result identity');
      }
      if (results.length >= MAX_TOTAL_RESULTS) {
        throw new Error('Result history exceeds maximum row limit');
      }
      seenIds.add(id);
      results.push({ id, agentId, headSha, outcome });
    }

    if (complete && hasNext) {
      throw new Error('Complete result history page cannot include a next cursor');
    }

    if (!hasNext) {
      if (complete) {
        return { binding: copyBinding(capturedBinding), complete: true, results };
      }
      return { binding: copyBinding(capturedBinding), complete: false, results: [] };
    }

    if (nextCursor === cursor || seenCursors.has(nextCursor)) {
      throw new Error('Result history cursor did not advance');
    }
    seenCursors.add(nextCursor);

    if (shouldStopBetweenPages?.()) {
      return { binding: copyBinding(capturedBinding), complete: false, results: [] };
    }

    if (pageIndex === maxPages - 1) {
      return { binding: copyBinding(capturedBinding), complete: false, results: [] };
    }

    cursor = nextCursor;
  }

  return { binding: copyBinding(capturedBinding), complete: false, results: [] };
}

/**
 * Create a reusable offline fixture reader for `readBoundResultHistory` that
 * walks bounded, revision-consistent pages and snapshots each page before the
 * next read can reuse its buffers.
 */
export function createPaginatedHistoryReader(
  options: PaginatedHistoryReaderOptions,
): (binding: ResultHistoryBinding) => Promise<BoundResultHistorySnapshot> {
  if (!options || !validPageBudget(options.maxPages) || typeof options.readPage !== 'function') {
    throw new Error('Invalid paginated history reader options');
  }
  const capturedMaxPages = options.maxPages;
  const capturedReadPage = options.readPage;
  return (binding: ResultHistoryBinding) =>
    readPaginatedSnapshot(binding, capturedMaxPages, capturedReadPage);
}

/**
 * Read a paginated offline result history through `readBoundResultHistory`,
 * checking the current head before, between and after page reads so partial
 * results are never projected on failure or head movement.
 */
export async function readPaginatedResultHistory(
  input: ReadPaginatedResultHistoryInput,
): Promise<BoundResultHistoryReadResult> {
  if (
    !input ||
    !validBinding(input.binding) ||
    !validPageBudget(input.maxPages) ||
    typeof input.readPage !== 'function' ||
    typeof input.getCurrentHead !== 'function' ||
    !Array.isArray(input.requiredAgents) ||
    input.requiredAgents.length === 0
  ) {
    return { status: 'unavailable', reason: 'scope_mismatch' };
  }

  const capturedBinding = copyBinding(input.binding);
  const capturedHeadSha = input.expectedHeadSha;
  const capturedRequiredAgents = [...input.requiredAgents];
  const capturedGetCurrentHead = input.getCurrentHead;
  const capturedMaxPages = input.maxPages;
  const capturedReadPage = input.readPage;
  let headChangedBetweenPages = false;

  const result = await readBoundResultHistory({
    binding: capturedBinding,
    expectedHeadSha: capturedHeadSha,
    requiredAgents: capturedRequiredAgents,
    getCurrentHead: capturedGetCurrentHead,
    readFixture: (binding) =>
      readPaginatedSnapshot(binding, capturedMaxPages, capturedReadPage, () => {
        if (capturedGetCurrentHead() !== capturedHeadSha) {
          headChangedBetweenPages = true;
          return true;
        }
        return false;
      }),
  });

  if (headChangedBetweenPages) {
    return { status: 'unavailable', reason: 'changed_head' };
  }

  return result;
}
