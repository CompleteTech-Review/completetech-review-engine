import { describe, expect, it, vi } from 'vitest';
import { commentRevisionKey, type CommentRevision } from '../src/planning-session-sweep.js';
import {
  readPlanningSweepInventory,
  type PlanningSweepSource,
} from '../src/planning-sweep-inventory.js';

const repo = { tenantId: 'tenant', repositoryId: 'repo' };
const session = { ...repo, sessionKey: 'one', status: 'open' } as const;
const edit = { ...repo, sessionKey: 'one', commentId: '7', revision: '  v2|É\n' };
const candidate = (item: CommentRevision) => ({ ...item, key: commentRevisionKey(item) });
const unavailable = { status: 'unavailable' };

function source(overrides: Partial<PlanningSweepSource> = {}): PlanningSweepSource {
  return {
    async readSessions(request) {
      return { ...request, items: [session], next: null };
    },
    async readComments(request) {
      return { ...request, items: [edit], next: null };
    },
    async readQueued(request) {
      return { ...request, items: [], next: null };
    },
    async readProcessed(request) {
      return { ...request, items: [], next: null };
    },
    ...overrides,
  };
}

describe('offline planning sweep inventory', () => {
  it('finds a final-page edit and uses exact webhook keys across duplicate pages and sessions', async () => {
    const other = { ...edit, sessionKey: 'two' };
    const queued = { ...edit, commentId: '8' };
    const processed = { ...edit, commentId: '9' };
    const calls: [string, string | null][] = [];
    const pages = source({
      async readSessions(request) {
        return request.after === null
          ? {
              ...request,
              items: [session, { ...session, sessionKey: 'done', status: 'completed' }],
              next: 'p2',
            }
          : { ...request, items: [session, { ...session, sessionKey: 'two' }], next: null };
      },
      async readComments(request) {
        calls.push([request.sessionKey, request.after]);
        if (request.sessionKey === 'two') return { ...request, items: [other], next: null };
        if (request.after === null) return { ...request, items: [queued], next: 'p2' };
        if (request.after === 'p2') return { ...request, items: [], next: ' last ' };
        if (request.after !== ' last ') return null;
        return { ...request, items: [queued, processed, edit], next: null };
      },
      async readQueued(request) {
        return request.after === null
          ? { ...request, items: [], next: 'p2' }
          : { ...request, items: [queued], next: null };
      },
      async readProcessed(request) {
        const older = { ...edit, revision: edit.revision.trim() };
        return request.after === null
          ? { ...request, items: [older], next: 'p2' }
          : { ...request, items: [older, processed], next: null };
      },
    });
    expect(await readPlanningSweepInventory(pages, repo)).toEqual({
      status: 'complete',
      candidates: [candidate(edit), candidate(other)],
    });
    const thread = [
      ['one', null],
      ['one', 'p2'],
      ['one', ' last '],
    ];
    expect(calls).toEqual([...thread, ...thread, ['two', null]]);

    // Replay the webhook observation in just one session.
    const replay: PlanningSweepSource = {
      ...pages,
      async readQueued(request) {
        return { ...request, items: [queued, edit], next: null };
      },
    };
    expect(await readPlanningSweepInventory(replay, repo)).toEqual({
      status: 'complete',
      candidates: [candidate(other)],
    });
  });

  it('distinguishes terminal empty lists and threads from missing pages', async () => {
    const empty = { status: 'complete', candidates: [] };
    const readComments = vi.fn<PlanningSweepSource['readComments']>(async (request) => ({
      ...request,
      items: [],
      next: null,
    }));
    expect(
      await readPlanningSweepInventory(
        source({
          async readSessions(request) {
            return { ...request, items: [], next: null };
          },
          readComments,
        }),
        repo,
      ),
    ).toEqual(empty);
    expect(readComments).not.toHaveBeenCalled();
    expect(await readPlanningSweepInventory(source({ readComments }), repo)).toEqual(empty);
    expect(readComments).toHaveBeenCalledOnce();
  });

  it('copies the requested scope, session and all revision rows before later callbacks reuse them', async () => {
    const scope = { ...repo };
    const row = { ...session, sessionKey: 'one' };
    const comment = { ...edit };
    const queued = { ...edit, commentId: '8' };
    const processed = { ...edit, commentId: '9' };
    const pages = source({
      async readSessions(request) {
        scope.repositoryId = 'changed';
        if (request.after === null) return { ...request, items: [row], next: 'more' };
        row.sessionKey = 'changed';
        return { ...request, items: [], next: null };
      },
      async readComments(request) {
        if (request.after === null)
          return { ...request, items: [comment, { ...queued }, { ...processed }], next: 'more' };
        comment.revision = 'changed';
        return { ...request, items: [], next: null };
      },
      async readQueued(request) {
        if (request.after === null) return { ...request, items: [queued], next: 'more' };
        queued.commentId = '7';
        return { ...request, items: [], next: null };
      },
      async readProcessed(request) {
        if (request.after === null) return { ...request, items: [processed], next: 'more' };
        processed.commentId = '7';
        return { ...request, items: [], next: null };
      },
    });
    expect(await readPlanningSweepInventory(pages, scope)).toEqual({
      status: 'complete',
      candidates: [candidate(edit)],
    });
  });

  it('preserves the pure sweep conflict checks for repeated sessions and comments', async () => {
    let observation = 0;
    const repeated = source({
      async readSessions(request) {
        return { ...request, items: [session, session], next: null };
      },
      async readComments(request) {
        return { ...request, items: observation++ === 0 ? [edit] : [], next: null };
      },
    });
    expect(await readPlanningSweepInventory(repeated, repo)).toEqual(unavailable);
    const states = source({
      async readSessions(request) {
        return request.after === null
          ? { ...request, items: [session], next: 'more' }
          : { ...request, items: [{ ...session, status: 'completed' }], next: null };
      },
    });
    expect(await readPlanningSweepInventory(states, repo)).toEqual(unavailable);
    const conflicting = source({
      async readComments(request) {
        return request.after === null
          ? { ...request, items: [edit], next: 'more' }
          : { ...request, items: [{ ...edit, revision: 'different' }], next: null };
      },
    });
    expect(await readPlanningSweepInventory(conflicting, repo)).toEqual(unavailable);
  });

  it.each(['readSessions', 'readComments', 'readQueued', 'readProcessed'] as const)(
    'requires a terminal page from %s',
    async (stream) => {
      const reader = vi.fn((request: { after: string | null }) =>
        Promise.resolve(request.after === null ? { ...request, items: [], next: 'next' } : null),
      );
      expect(await readPlanningSweepInventory(source({ [stream]: reader }), repo)).toEqual(
        unavailable,
      );
      expect(reader).toHaveBeenCalledTimes(2);
    },
  );

  it('stops before opening a thread on invalid authority, session page or session row', async () => {
    const readComments = vi.fn(source().readComments);
    const readSessions = vi.fn(source().readSessions);
    const pages = source({ readComments, readSessions });
    for (const scope of [
      { ...repo, tenantId: '' },
      { ...repo, repositoryId: ' ' },
    ]) {
      expect(await readPlanningSweepInventory(pages, scope)).toEqual(unavailable);
    }
    expect(readSessions).not.toHaveBeenCalled();
    for (const invalid of [
      { tenantId: 'other' },
      { repositoryId: 'other' },
      { items: [{ ...session, tenantId: 'other' }] },
      { items: [{ ...session, sessionKey: ' ' }] },
    ]) {
      const mismatch = source({
        readComments,
        async readSessions(request) {
          return { ...request, items: [session], next: null, ...invalid };
        },
      });
      expect(await readPlanningSweepInventory(mismatch, repo)).toEqual(unavailable);
    }
    expect(readComments).not.toHaveBeenCalled();
  });

  it.each([
    { sessionKey: 'two' },
    { tenantId: 'other' },
    { repositoryId: 'other' },
    { after: null },
    { stream: 'processed' },
    { next: '' },
    { next: undefined },
    { items: null },
    { items: [{ ...edit, sessionKey: 'two' }] },
    { items: [{ ...edit, repositoryId: 'other' }] },
    { items: [{ ...edit, revision: ' ' }] },
  ])('rejects a malformed or misbound later comment page %j', async (change) => {
    const readQueued = vi.fn(source().readQueued);
    const pages = source({
      readQueued,
      async readComments(request) {
        const page = { ...request, items: [edit], next: null };
        if (request.after === null) return { ...page, next: 'more' };
        return { ...page, ...change } as typeof page;
      },
    });
    expect(await readPlanningSweepInventory(pages, repo)).toEqual(unavailable);
    expect(readQueued).not.toHaveBeenCalled();
  });

  it('withholds all candidates on mismatched or failed known-revision reads', async () => {
    const invalid: Partial<PlanningSweepSource>[] = [
      {
        async readQueued(request) {
          return { ...request, repositoryId: 'other', items: [], next: null };
        },
      },
      {
        async readProcessed(request) {
          return { ...request, tenantId: 'other', items: [], next: null };
        },
      },
      {
        async readQueued(request) {
          return { ...request, items: [{ ...edit, tenantId: 'other' }], next: null };
        },
      },
      {
        async readProcessed(request) {
          return { ...request, items: [{ ...edit, repositoryId: 'other' }], next: null };
        },
      },
      {
        async readProcessed() {
          throw new Error('local read failed');
        },
      },
    ];
    for (const overrides of invalid) {
      expect(await readPlanningSweepInventory(source(overrides), repo)).toEqual(unavailable);
    }
  });

  it('stops a cursor cycle before rereading any position', async () => {
    const positions: (string | null)[] = [];
    const pages = source({
      async readProcessed(request) {
        positions.push(request.after);
        return { ...request, items: [], next: request.after === 'a' ? 'b' : 'a' };
      },
    });
    expect(await readPlanningSweepInventory(pages, repo)).toEqual(unavailable);
    expect(positions).toEqual([null, 'a', 'b']);
  });

  it('bounds total calls and records, counting empty pages and duplicates', async () => {
    const readSessions = vi.fn(source().readSessions);
    const readProcessed = vi.fn(source().readProcessed);
    const pages = source({ readSessions, readProcessed });
    for (const maxPages of [0, -1, 1.5, Infinity, NaN, 1001]) {
      expect(await readPlanningSweepInventory(pages, repo, { maxPages })).toEqual(unavailable);
    }
    for (const maxItems of [0, 0.5, NaN, 10_001]) {
      expect(await readPlanningSweepInventory(pages, repo, { maxItems })).toEqual(unavailable);
    }
    expect(readSessions).not.toHaveBeenCalled();
    expect(await readPlanningSweepInventory(pages, repo, { maxPages: 3 })).toEqual(unavailable);
    expect(readProcessed).not.toHaveBeenCalled();
    expect(await readPlanningSweepInventory(pages, repo, { maxPages: 4, maxItems: 2 })).toEqual({
      status: 'complete',
      candidates: [candidate(edit)],
    });
    const overflow = source({
      async readComments(request) {
        return { ...request, items: [edit, edit], next: null };
      },
    });
    expect(await readPlanningSweepInventory(overflow, repo, { maxItems: 2 })).toEqual(unavailable);
  });

  it('honors cancellation before reading and during the final callback', async () => {
    const controller = new AbortController();
    const readSessions = vi.fn(source().readSessions);
    const pages = source({
      readSessions,
      async readProcessed(request, signal) {
        if (signal === controller.signal) controller.abort();
        return { ...request, items: [], next: null };
      },
    });
    expect(await readPlanningSweepInventory(pages, repo, { signal: AbortSignal.abort() })).toEqual(
      unavailable,
    );
    expect(readSessions).not.toHaveBeenCalled();
    expect(await readPlanningSweepInventory(pages, repo, { signal: controller.signal })).toEqual(
      unavailable,
    );
    expect(controller.signal.aborted).toBe(true);
  });

  it('handles a callback that cancels and throws synchronously', async () => {
    const controller = new AbortController();
    const pages = source({
      readProcessed() {
        controller.abort();
        throw new Error('cancelled locally');
      },
    });
    expect(await readPlanningSweepInventory(pages, repo, { signal: controller.signal })).toEqual(
      unavailable,
    );
  });

  it('can cancel a pending source without affecting a concurrent sweep', async () => {
    const controller = new AbortController();
    const readComments = vi.fn(source().readComments);
    const pending = readPlanningSweepInventory(
      source({
        readComments,
        readSessions: () => new Promise(() => {}),
      }),
      repo,
      { signal: controller.signal },
    );
    const other = readPlanningSweepInventory(source(), repo);
    controller.abort();
    expect(await pending).toEqual(unavailable);
    expect(readComments).not.toHaveBeenCalled();
    expect(await other).toEqual({ status: 'complete', candidates: [candidate(edit)] });
  });
});
