import { describe, expect, it } from 'vitest';
import {
  commentRevisionKey,
  sweepPlanningSessions,
  type SweepInput,
} from '../src/planning-session-sweep.js';

const scope = { tenantId: 'tenant', repositoryId: 'repo', sessionKey: 'session' };
const comment = { commentId: '7', revision: '2026-01-01T00:00:00Z' };
const input = (): SweepInput => ({
  sessions: {
    status: 'complete',
    items: [{ ...scope, status: 'open', comments: { status: 'complete', items: [comment] } }],
  },
  processed: { status: 'complete', items: [] },
  queued: { status: 'complete', items: [] },
});
const key = commentRevisionKey({ ...scope, ...comment });

describe('planning session sweep', () => {
  it('returns deterministic candidates and collapses duplicate pages', () => {
    const session = input().sessions;
    if (session.status !== 'complete') throw new Error('fixture');
    const result = sweepPlanningSessions({
      ...input(),
      sessions: { status: 'complete', items: [session.items[0]!, session.items[0]!] },
    });
    expect(result).toEqual({ status: 'complete', candidates: [{ ...scope, ...comment, key }] });
    expect(sweepPlanningSessions(input())).toEqual(result);
  });

  it('compares exact revisions and skips processed and queued work', () => {
    const edited = { ...comment, revision: '2026-01-02T00:00:00Z' };
    const session = {
      ...scope,
      status: 'open' as const,
      comments: { status: 'complete' as const, items: [edited] },
    };
    const old = { ...scope, ...comment };
    const updated = { ...scope, ...edited };
    expect(
      sweepPlanningSessions({
        ...input(),
        sessions: { status: 'complete', items: [session] },
        processed: { status: 'complete', items: [old] },
      }),
    ).toEqual({
      status: 'complete',
      candidates: [{ ...updated, key: commentRevisionKey(updated) }],
    });
    expect(
      sweepPlanningSessions({
        ...input(),
        sessions: { status: 'complete', items: [session] },
        queued: { status: 'complete', items: [updated] },
      }),
    ).toEqual({ status: 'complete', candidates: [] });
    expect(
      sweepPlanningSessions({ ...input(), processed: { status: 'complete', items: [old] } }),
    ).toEqual({ status: 'complete', candidates: [] });
  });

  it('requires repeated complete threads to have the same deduplicated inventory', () => {
    const other = { commentId: '8', revision: 'another' };
    const thread = (items: (typeof comment)[]) => ({
      ...scope,
      status: 'open' as const,
      comments: { status: 'complete' as const, items },
    });
    for (const items of [
      [thread([comment]), thread([])],
      [thread([]), thread([comment])],
      [thread([comment, other]), thread([comment])],
      [thread([comment]), thread([comment, other])],
      [thread([comment]), thread([{ ...comment, revision: 'new' }])],
    ]) {
      expect(
        sweepPlanningSessions({ ...input(), sessions: { status: 'complete', items } }),
      ).toEqual({ status: 'unavailable' });
    }
    const items = [thread([comment, other, comment]), thread([other, comment])];
    const result = sweepPlanningSessions({ ...input(), sessions: { status: 'complete', items } });
    expect(result).toEqual({
      status: 'complete',
      candidates: [comment, other]
        .map((item) => ({ ...scope, ...item, key: commentRevisionKey({ ...scope, ...item }) }))
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
    });
  });

  it('ignores completed sessions and isolates repository and tenant identities', () => {
    const other = { ...scope, repositoryId: 'other' };
    const third = { ...scope, tenantId: 'other' };
    const thread = { status: 'complete' as const, items: [comment] };
    const completed = { ...scope, sessionKey: 'completed' };
    const result = sweepPlanningSessions({
      ...input(),
      sessions: {
        status: 'complete',
        items: [
          { ...completed, status: 'completed', comments: thread },
          { ...scope, status: 'open', comments: thread },
          { ...other, status: 'open', comments: thread },
          { ...third, status: 'open', comments: thread },
        ],
      },
      processed: { status: 'complete', items: [{ ...scope, ...comment }] },
    });
    expect(result.status).toBe('complete');
    if (result.status !== 'complete') throw new Error('fixture');
    expect(result.candidates).toHaveLength(2);
    expect(new Set(result.candidates.map((candidate) => candidate.key))).toEqual(
      new Set([
        commentRevisionKey({ ...other, ...comment }),
        commentRevisionKey({ ...third, ...comment }),
      ]),
    );
  });

  it('distinguishes unavailable and incomplete observations from empty threads', () => {
    expect(sweepPlanningSessions({ ...input(), sessions: { status: 'unavailable' } })).toEqual({
      status: 'unavailable',
    });
    expect(sweepPlanningSessions({ ...input(), processed: { status: 'unavailable' } })).toEqual({
      status: 'unavailable',
    });
    expect(sweepPlanningSessions({ ...input(), queued: { status: 'unavailable' } })).toEqual({
      status: 'unavailable',
    });
    expect(
      sweepPlanningSessions({
        ...input(),
        sessions: {
          status: 'complete',
          items: [{ ...scope, status: 'open', comments: { status: 'unavailable' } }],
        },
      }),
    ).toEqual({ status: 'unavailable' });
    expect(
      sweepPlanningSessions({
        ...input(),
        sessions: {
          status: 'complete',
          items: [{ ...scope, status: 'open', comments: { status: 'complete', items: [] } }],
        },
      }),
    ).toEqual({ status: 'complete', candidates: [] });
  });

  it('refuses inconsistent pages and invalid identities without partial results', () => {
    const thread = { status: 'complete' as const, items: [comment] };
    expect(
      sweepPlanningSessions({
        ...input(),
        sessions: {
          status: 'complete',
          items: [
            { ...scope, status: 'open', comments: thread },
            { ...scope, status: 'completed', comments: thread },
          ],
        },
      }),
    ).toEqual({ status: 'unavailable' });
    expect(
      sweepPlanningSessions({
        ...input(),
        sessions: {
          status: 'complete',
          items: [
            {
              ...scope,
              status: 'open',
              comments: { status: 'complete', items: [comment, { ...comment, revision: 'new' }] },
            },
          ],
        },
      }),
    ).toEqual({ status: 'unavailable' });
    expect(() => commentRevisionKey({ ...scope, ...comment, repositoryId: ' ' })).toThrow();
    expect(
      sweepPlanningSessions({
        ...input(),
        queued: { status: 'complete', items: [{ ...scope, ...comment, revision: '' }] },
      }),
    ).toEqual({ status: 'unavailable' });
  });

  it('allows replay after a webhook wins the atomic admission race', () => {
    const candidate = { ...scope, ...comment };
    const admitted = new Set<string>();
    const webhookKey = commentRevisionKey(candidate);
    admitted.add(webhookKey);
    const result = sweepPlanningSessions(input());
    if (result.status !== 'complete') throw new Error('fixture');
    for (const item of result.candidates) admitted.add(item.key);
    expect(admitted.size).toBe(1);
    expect(
      sweepPlanningSessions({ ...input(), queued: { status: 'complete', items: [candidate] } }),
    ).toEqual({ status: 'complete', candidates: [] });
  });
});
