import { describe, expect, it } from 'vitest';
import {
  commentRevisionKey,
  type CommentRevision,
  type SweepResult,
} from '../src/planning-session-sweep.js';
import {
  admitCommentRevision,
  coordinateSweepAdmissions,
  type AtomicCommentAdmission,
} from '../src/sweep-comment-admission.js';

const scope = { tenantId: 'tenant-a', repositoryId: 'repo', sessionKey: 'session' };
const revision = (value: string): CommentRevision => ({
  ...scope,
  commentId: 'comment-1',
  revision: value,
});
const candidate = (value: string) => ({
  ...revision(value),
  key: commentRevisionKey(revision(value)),
});

function sharedStore() {
  let open = true;
  let current = 'r1';
  const admitted = new Set<string>();
  const calls: string[] = [];
  const admit: AtomicCommentAdmission = async (request) => {
    calls.push(request.key);
    if (!open) return { status: 'unavailable' };
    if (request.comment.revision !== current) return { status: 'superseded' };
    if (admitted.has(request.key)) return { status: 'reused' };
    admitted.add(request.key);
    return { status: 'queued' };
  };
  return {
    admit,
    calls,
    close: () => {
      open = false;
    },
    edit: (next: string) => {
      current = next;
    },
  };
}

describe('sweep comment admission', () => {
  it('shares atomic admission across a webhook racing a sweep', async () => {
    const store = sharedStore();
    const sweep: SweepResult = { status: 'complete', candidates: [candidate('r1')] };
    const results = await Promise.all([
      admitCommentRevision(revision('r1'), store.admit),
      coordinateSweepAdmissions(sweep, store.admit),
    ]);
    expect(results[0]).toEqual({ status: 'newly-queued', key: candidate('r1').key });
    expect(results[1]).toEqual({
      status: 'complete',
      results: [{ status: 'reused', key: candidate('r1').key }],
    });
    expect(store.calls).toHaveLength(2);
  });

  it('reuses committed admission after the first acknowledgement is lost', async () => {
    const store = sharedStore();
    let first = true;
    const flaky: AtomicCommentAdmission = async (request) => {
      const result = await store.admit(request);
      if (first) {
        first = false;
        throw new Error('ack lost');
      }
      return result;
    };
    expect(await admitCommentRevision(revision('r1'), flaky)).toEqual({
      status: 'unavailable',
      key: candidate('r1').key,
    });
    expect(await admitCommentRevision(revision('r1'), flaky)).toEqual({
      status: 'reused',
      key: candidate('r1').key,
    });
  });

  it('reports a newer edit as superseded and a closed session as unavailable', async () => {
    const store = sharedStore();
    store.edit('r2');
    expect(await admitCommentRevision(revision('r1'), store.admit)).toEqual({
      status: 'superseded',
      key: candidate('r1').key,
    });
    store.close();
    expect(await admitCommentRevision(revision('r2'), store.admit)).toEqual({
      status: 'unavailable',
      key: candidate('r2').key,
    });
  });

  it('keeps identical comment revisions separate across tenants', async () => {
    const store = sharedStore();
    const otherTenant = { ...revision('r1'), tenantId: 'tenant-b' };
    const results = await coordinateSweepAdmissions(
      {
        status: 'complete',
        candidates: [candidate('r1'), { ...otherTenant, key: commentRevisionKey(otherTenant) }],
      },
      store.admit,
    );
    expect(results).toEqual({
      status: 'complete',
      results: [
        { status: 'newly-queued', key: candidate('r1').key },
        { status: 'newly-queued', key: commentRevisionKey(otherTenant) },
      ],
    });
    expect(new Set(store.calls).size).toBe(2);
  });

  it('does not invoke admission for an incomplete sweep inventory', async () => {
    let calls = 0;
    const admit: AtomicCommentAdmission = async () => {
      calls += 1;
      return { status: 'queued' };
    };
    expect(await coordinateSweepAdmissions({ status: 'unavailable' }, admit)).toEqual({
      status: 'unavailable',
      results: [],
    });
    expect(calls).toBe(0);
  });

  it('does not expose comment bodies in any report', async () => {
    const store = sharedStore();
    const withBody = { ...revision('r1'), body: 'private comment text' };
    const result = await admitCommentRevision(withBody, store.admit);
    expect(JSON.stringify(result)).not.toContain('private comment text');
  });

  it('reports invalid webhook identity as unavailable without a fabricated key', async () => {
    let calls = 0;
    const admit: AtomicCommentAdmission = async () => {
      calls += 1;
      return { status: 'queued' };
    };
    expect(await admitCommentRevision({ ...revision('r1'), tenantId: ' ' }, admit)).toEqual({
      status: 'unavailable',
    });
    expect(calls).toBe(0);
  });
});
