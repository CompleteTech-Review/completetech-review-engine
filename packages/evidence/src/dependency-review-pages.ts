import {
  normalizeDependencyReviewDelta,
  type DependencyReviewBinding,
  type DependencyReviewChange,
  type NormalizedDependencyReviewDelta,
} from './dependency-review-delta.js';

/** Maximum reader calls, including the initial page. */
export const DEPENDENCY_REVIEW_MAX_PAGES = 100;

/** Maximum length for an opaque continuation cursor. */
export const DEPENDENCY_REVIEW_MAX_CURSOR_LENGTH = 1024;

/** Maximum accumulated raw change records across all pages before deduplication. */
export const DEPENDENCY_REVIEW_MAX_RECORDS = 10_000;

/** One caller-decoded dependency comparison page. `complete` explicitly confirms terminal coverage. */
export interface DependencyReviewPage {
  readonly binding: DependencyReviewBinding;
  readonly changes: readonly DependencyReviewChange[];
  readonly nextCursor: string | null;
  readonly complete: boolean;
}

export interface DependencyReviewPagesRequest {
  readonly binding: DependencyReviewBinding;
  readonly readPage: (cursor: string | null) => Promise<DependencyReviewPage>;
}

function sameBinding(
  trusted: DependencyReviewBinding,
  candidate: unknown,
): candidate is DependencyReviewBinding {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return false;
  }
  const binding = candidate as DependencyReviewBinding;
  return (
    binding.repository === trusted.repository &&
    binding.baseSha === trusted.baseSha &&
    binding.headSha === trusted.headSha
  );
}

function snapshotPage(
  page: DependencyReviewPage,
  trusted: DependencyReviewBinding,
  remainingRecords: number,
): { changes: DependencyReviewChange[]; nextCursor: string | null; complete: boolean } {
  if (!page || typeof page !== 'object' || Array.isArray(page)) {
    throw new Error('invalid dependency review input');
  }
  if (!sameBinding(trusted, page.binding)) {
    throw new Error('invalid dependency review input');
  }
  if (
    !Array.isArray(page.changes) ||
    (page.nextCursor !== null &&
      (typeof page.nextCursor !== 'string' ||
        page.nextCursor.length === 0 ||
        page.nextCursor.length > DEPENDENCY_REVIEW_MAX_CURSOR_LENGTH)) ||
    typeof page.complete !== 'boolean'
  ) {
    throw new Error('invalid dependency review input');
  }
  if (page.changes.length > remainingRecords) {
    throw new Error('invalid dependency review input');
  }

  // Copy both the array and each decoded change before another reader call can reuse them.
  const changes = page.changes.map((change) => {
    if (!change || typeof change !== 'object' || Array.isArray(change)) {
      throw new Error('invalid dependency review input');
    }
    return {
      repository: change.repository,
      baseSha: change.baseSha,
      headSha: change.headSha,
      packageName: change.packageName,
      ecosystem: change.ecosystem,
      manifest: change.manifest,
      action: change.action,
      version: change.version,
      source: change.source,
    };
  });

  return {
    changes,
    nextCursor: page.nextCursor,
    complete: page.complete,
  };
}

/**
 * Reads caller-supplied decoded dependency review pages and normalizes them
 * against an authorized comparison binding. Reader failures and ambiguous or
 * exhausted pagination produce an incomplete delta; malformed, mismatched,
 * oversized or conflicting inputs are rejected.
 */
export async function readDependencyReviewPages(
  request: DependencyReviewPagesRequest,
): Promise<NormalizedDependencyReviewDelta> {
  if (
    !request ||
    typeof request !== 'object' ||
    Array.isArray(request) ||
    !request.binding ||
    typeof request.binding !== 'object' ||
    Array.isArray(request.binding) ||
    typeof request.readPage !== 'function'
  ) {
    throw new Error('invalid dependency review input');
  }

  const trusted: DependencyReviewBinding = {
    repository: request.binding.repository,
    baseSha: request.binding.baseSha,
    headSha: request.binding.headSha,
  };
  normalizeDependencyReviewDelta(trusted, { binding: trusted, complete: false, changes: [] });

  const changes: DependencyReviewChange[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | null = null;
  let complete = false;

  for (let pagesRead = 0; pagesRead < DEPENDENCY_REVIEW_MAX_PAGES; pagesRead += 1) {
    let rawPage: DependencyReviewPage;
    try {
      rawPage = await request.readPage(cursor);
    } catch {
      break;
    }

    const snapshot = snapshotPage(rawPage, trusted, DEPENDENCY_REVIEW_MAX_RECORDS - changes.length);
    changes.push(...snapshot.changes);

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

  return normalizeDependencyReviewDelta(trusted, {
    binding: trusted,
    complete,
    changes,
  });
}
