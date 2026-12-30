import { describe, expect, it, vi } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  type CheckRunRecord,
  type CheckRunWriter,
} from '../src/check-run.js';
import { createMergeGroupScopedExecution } from '../src/merge-group-scoped-execution.js';

const prHead = 'a'.repeat(40);
const groupHead = 'b'.repeat(40);
const tree = 'c'.repeat(40);
const inputs = {
  baseSha: 'd'.repeat(40),
  effectivePolicyDigest: 'e'.repeat(64),
  reviewInputsDigest: 'f'.repeat(64),
};
const delivery = {
  action: 'checks_requested' as const,
  installationId: 1,
  repositoryId: 2,
  headSha: groupHead,
};
const source = {
  installationId: 1,
  repositoryId: 2,
  pullRequestNumber: 3,
  runId: 'run-1',
  prHeadSha: prHead,
  prTreeSha: tree,
  mergeGroupHeadSha: groupHead,
  mergeGroupTreeSha: tree,
  reviewedInputs: inputs,
  mergeGroupInputs: inputs,
  check: {
    name: AGGREGATE_CHECK_NAME,
    head_sha: prHead,
    status: 'completed' as const,
    conclusion: 'failure' as const,
    output: { title: 'Review', summary: 'Finding', text: 'Details' },
  },
};
const comparison = {
  baseSha: inputs.baseSha,
  headSha: groupHead,
  prHeadSha: prHead,
  prTreeSha: tree,
  mergeGroupTreeSha: tree,
  changes: [{ path: 'src/new.ts', previousPath: 'src/old.ts' }],
  agents: [
    { id: 'old-path', paths: ['src/old.ts'] },
    { id: 'new-path', paths: ['src/new.ts'] },
    { id: 'unrelated', paths: ['docs/guide.md'] },
  ],
  reviewedContextDigest: '1'.repeat(64),
  groupContextDigest: '1'.repeat(64),
};

function fixture(specialist: Parameters<typeof createMergeGroupScopedExecution>[2]) {
  let current: CheckRunRecord;
  const writer: CheckRunWriter = {
    create: vi.fn(
      async (request) =>
        (current = {
          id: 10,
          name: request.name,
          headSha: request.head_sha,
          externalId: request.external_id,
          status: 'queued',
          conclusion: null,
          detailsUrl: request.details_url,
        }),
    ),
    get: vi.fn(async () => current),
    update: vi.fn(
      async (_id, request) =>
        (current = {
          ...current,
          status: request.status,
          conclusion: request.status === 'completed' ? request.conclusion : null,
        }),
    ),
  };
  return {
    writer,
    execute: createMergeGroupScopedExecution(writer, 'https://app.example.test', specialist),
  };
}

describe('merge group scoped execution', () => {
  it('dispatches both sides of a rename at the group head and skips unrelated agents', async () => {
    const specialist = vi.fn(async ({ agentId, headSha }) => ({ agentId, headSha }));
    const { execute, writer } = fixture(specialist);
    await expect(execute(comparison, delivery, source)).resolves.toEqual({
      kind: 'scoped',
      headSha: groupHead,
      completed: [
        { agentId: 'new-path', headSha: groupHead },
        { agentId: 'old-path', headSha: groupHead },
      ],
      unfinished: [],
    });
    expect(specialist.mock.calls.map(([request]) => request.agentId)).toEqual([
      'new-path',
      'old-path',
    ]);
    expect(specialist.mock.calls.every(([request]) => request.headSha === groupHead)).toBe(true);
    expect(writer.create).not.toHaveBeenCalled();
  });

  it('marks a receipt for the wrong head unfinished', async () => {
    const specialist = vi.fn(async ({ agentId }) => ({ agentId, headSha: prHead }));
    const { execute } = fixture(specialist);
    await expect(execute(comparison, delivery, source)).resolves.toMatchObject({
      kind: 'scoped',
      completed: [],
      unfinished: [
        { agentId: 'new-path', reason: 'mismatched_receipt' },
        { agentId: 'old-path', reason: 'mismatched_receipt' },
      ],
    });
  });

  it('reports cancellation and all work not started after cancellation', async () => {
    const controller = new AbortController();
    const specialist = vi.fn(async ({ agentId, headSha }) => {
      if (agentId === 'new-path') controller.abort();
      return { agentId, headSha };
    });
    const { execute } = fixture(specialist);
    await expect(execute(comparison, delivery, source, controller.signal)).resolves.toEqual({
      kind: 'scoped',
      headSha: groupHead,
      completed: [],
      unfinished: [
        { agentId: 'new-path', reason: 'cancelled' },
        { agentId: 'old-path', reason: 'cancelled' },
      ],
    });
    expect(specialist).toHaveBeenCalledTimes(1);
  });

  it('does not dispatch for equal-tree reuse and preserves the coordinator publication result', async () => {
    const specialist = vi.fn(async ({ agentId, headSha }) => ({ agentId, headSha }));
    const { execute, writer } = fixture(specialist);
    const noChanges = { ...comparison, changes: [{ path: 'unrelated.txt' }] };
    await expect(execute(noChanges, delivery, source)).resolves.toMatchObject({
      kind: 'published',
      headSha: groupHead,
    });
    expect(specialist).not.toHaveBeenCalled();
    expect(writer.create).toHaveBeenCalledTimes(1);
  });

  it('preserves full and unresolved coordinator outcomes without dispatch', async () => {
    const specialist = vi.fn(async ({ agentId, headSha }) => ({ agentId, headSha }));
    const { execute, writer } = fixture(specialist);
    await expect(
      execute({ ...comparison, groupContextDigest: '2'.repeat(64) }, delivery, source),
    ).resolves.toEqual({
      kind: 'full',
      headSha: groupHead,
    });
    await expect(
      execute(
        { ...comparison, changes: [{ path: 'unrelated.txt' }], mergeGroupTreeSha: '9'.repeat(40) },
        delivery,
        { ...source, mergeGroupTreeSha: '9'.repeat(40) },
      ),
    ).resolves.toEqual({ kind: 'unresolved', headSha: groupHead, reason: 'tree-or-inputs-differ' });
    expect(specialist).not.toHaveBeenCalled();
    expect(writer.create).not.toHaveBeenCalled();
  });

  it('reports specialist failures as unfinished work', async () => {
    const specialist = vi.fn(async ({ agentId, headSha }) => {
      if (agentId === 'new-path') throw new Error('specialist failed');
      return { agentId, headSha };
    });
    const { execute } = fixture(specialist);
    await expect(execute(comparison, delivery, source)).resolves.toMatchObject({
      kind: 'scoped',
      completed: [{ agentId: 'old-path', headSha: groupHead }],
      unfinished: [{ agentId: 'new-path', reason: 'failed' }],
    });
  });

  it('preserves uncertain publication without dispatch', async () => {
    const specialist = vi.fn(async ({ agentId, headSha }) => ({ agentId, headSha }));
    const { execute, writer } = fixture(specialist);
    vi.mocked(writer.create).mockRejectedValueOnce(new Error('ambiguous writer result'));
    const noChanges = { ...comparison, changes: [{ path: 'unrelated.txt' }] };
    await expect(execute(noChanges, delivery, source)).resolves.toEqual({
      kind: 'write_uncertain',
      headSha: groupHead,
    });
    expect(specialist).not.toHaveBeenCalled();
  });
});
