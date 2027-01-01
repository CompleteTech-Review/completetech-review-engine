import {
  sweepPlanningSessions,
  type CommentRevision,
  type SessionObservation,
  type SessionScope,
  type SweepResult,
} from './planning-session-sweep.js';

type RepositoryScope = Pick<SessionScope, 'tenantId' | 'repositoryId'>;
type Session = Omit<SessionObservation, 'comments'>;
type Position = string | null;
type StreamScope = RepositoryScope & { readonly stream: string; readonly sessionKey?: string };
type PageRequest<S> = Readonly<S & { after: Position }>;
type PageReader<S extends StreamScope, T> = (
  request: PageRequest<S>,
  signal?: AbortSignal,
) => Promise<(PageRequest<S> & { readonly items: readonly T[]; readonly next: Position }) | null>;

export interface PlanningSweepSource {
  readonly readSessions: PageReader<RepositoryScope & { stream: 'sessions' }, Session>;
  readonly readComments: PageReader<SessionScope & { stream: 'comments' }, CommentRevision>;
  readonly readQueued: PageReader<RepositoryScope & { stream: 'queued' }, CommentRevision>;
  readonly readProcessed: PageReader<RepositoryScope & { stream: 'processed' }, CommentRevision>;
}

export interface PlanningSweepOptions {
  readonly maxPages?: number;
  readonly maxItems?: number;
  readonly signal?: AbortSignal;
}

const MAX_PAGES = 1_000;
const MAX_ITEMS = 10_000;

function nonblank(value: string): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

function copySession({ tenantId, repositoryId, sessionKey, status }: Session): Session {
  if (status !== 'open' && status !== 'completed') throw new Error('Invalid session status');
  return { tenantId, repositoryId, sessionKey, status };
}

function copyRevision({
  tenantId,
  repositoryId,
  sessionKey,
  commentId,
  revision,
}: CommentRevision): CommentRevision {
  if (!nonblank(commentId) || !nonblank(revision)) throw new Error('Invalid comment revision');
  return { tenantId, repositoryId, sessionKey, commentId, revision };
}

// A local callback may ignore cancellation and leave its promise pending.
async function waitForPage<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<T | null> {
  if (!signal) return read();
  signal.throwIfAborted();
  let cancel: () => void;
  const cancelled = new Promise<null>((resolve) => {
    cancel = () => resolve(null);
    signal.addEventListener('abort', cancel, { once: true });
  });
  try {
    return await Promise.race([cancelled, read()]);
  } finally {
    signal.removeEventListener('abort', cancel!);
  }
}

/** Read one already-authorized repository. Only the pure sweep produces candidates. */
export async function readPlanningSweepInventory(
  source: PlanningSweepSource,
  scope: RepositoryScope,
  options: PlanningSweepOptions = {},
): Promise<SweepResult> {
  const unavailable = { status: 'unavailable' } as const;
  try {
    const { tenantId, repositoryId } = scope;
    const repo = { tenantId, repositoryId };
    const { signal, maxPages = MAX_PAGES, maxItems = MAX_ITEMS } = options;
    if (
      !nonblank(tenantId) ||
      !nonblank(repositoryId) ||
      !Number.isInteger(maxPages) ||
      maxPages < 1 ||
      maxPages > MAX_PAGES ||
      !Number.isInteger(maxItems) ||
      maxItems < 1 ||
      maxItems > MAX_ITEMS
    )
      return unavailable;

    // Shared across all streams, including repeated sessions and empty pages.
    let pagesLeft = maxPages;
    let itemsLeft = maxItems;
    async function collect<const S extends StreamScope, T extends SessionScope>(
      expected: S,
      read: PageReader<S, T>,
      copy: (row: T) => T,
    ): Promise<T[]> {
      const items: T[] = [];
      const seen = new Set<string>();
      let after: Position = null;
      while (pagesLeft > 0) {
        pagesLeft--;
        const page = await waitForPage(
          () => read.call(source, { ...expected, after }, signal),
          signal,
        );
        signal?.throwIfAborted();
        if (
          !page ||
          page.stream !== expected.stream ||
          page.after !== after ||
          page.tenantId !== tenantId ||
          page.repositoryId !== repositoryId ||
          page.sessionKey !== expected.sessionKey
        ) {
          throw new Error('Missing or mismatched sweep page');
        }
        const { items: rows, next } = page;
        if (!Array.isArray(rows)) throw new Error('Missing sweep records');
        const count = rows.length;
        if (count > itemsLeft) throw new Error('Sweep record limit exceeded');
        itemsLeft -= count;
        for (let index = 0; index < count; index++) {
          const item = copy(rows[index]);
          if (
            item.tenantId !== tenantId ||
            item.repositoryId !== repositoryId ||
            !nonblank(item.sessionKey) ||
            (expected.sessionKey !== undefined && item.sessionKey !== expected.sessionKey)
          ) {
            throw new Error('Mismatched sweep record');
          }
          items.push(item);
        }
        if (next === null) return items;
        if (!nonblank(next) || seen.has(next)) throw new Error('Invalid sweep continuation');
        seen.add(next);
        after = next;
      }
      throw new Error('Sweep page limit exceeded');
    }

    const list = await collect({ ...repo, stream: 'sessions' }, source.readSessions, copySession);
    const sessions: SessionObservation[] = [];
    for (const session of list) {
      if (session.status === 'completed') {
        sessions.push({ ...session, comments: unavailable });
        continue;
      }
      const comments = await collect(
        { ...repo, sessionKey: session.sessionKey, stream: 'comments' },
        source.readComments,
        copyRevision,
      );
      sessions.push({ ...session, comments: { status: 'complete', items: comments } });
    }
    const queued = await collect({ ...repo, stream: 'queued' }, source.readQueued, copyRevision);
    const processed = await collect(
      { ...repo, stream: 'processed' },
      source.readProcessed,
      copyRevision,
    );
    signal?.throwIfAborted();
    return sweepPlanningSessions({
      sessions: { status: 'complete', items: sessions },
      queued: { status: 'complete', items: queued },
      processed: { status: 'complete', items: processed },
    });
  } catch {
    return unavailable;
  }
}
