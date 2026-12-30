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

describe('scoped receipt snapshots', () => {
  it('owns completed identities when a callback reuses and later mutates its receipt buffer', async () => {
    const buffer = { agentId: '', headSha: '' };
    const lateMutation: Array<() => void> = [];
    const specialist = vi.fn(async ({ agentId, headSha }) => {
      buffer.agentId = agentId;
      buffer.headSha = headSha;
      lateMutation.push(() => {
        buffer.agentId = 'late-rewrite';
        buffer.headSha = prHead;
      });
      return buffer;
    });
    const { execute, writer } = fixture(specialist);

    const result = await execute(comparison, delivery, source);
    lateMutation.forEach((mutate) => mutate());

    expect(result).toEqual({
      kind: 'scoped',
      headSha: groupHead,
      completed: [
        { agentId: 'new-path', headSha: groupHead },
        { agentId: 'old-path', headSha: groupHead },
      ],
      unfinished: [],
    });
    expect(result.kind).toBe('scoped');
    if (result.kind === 'scoped') {
      expect(Object.isFrozen(result.completed[0])).toBe(true);
      expect(result.completed[0]).not.toBe(buffer);
    }
    expect(specialist.mock.calls.map(([request]) => request.agentId)).toEqual([
      'new-path',
      'old-path',
    ]);
    expect(writer.create).not.toHaveBeenCalled();
  });

  it('preserves the first identity and marks only a wrong-head second receipt unfinished', async () => {
    let calls = 0;
    const buffer = { agentId: '', headSha: '' };
    const specialist = vi.fn(async ({ agentId, headSha }) => {
      calls++;
      buffer.agentId = agentId;
      buffer.headSha = calls === 2 ? prHead : headSha;
      return buffer;
    });
    const { execute, writer } = fixture(specialist);

    await expect(execute(comparison, delivery, source)).resolves.toEqual({
      kind: 'scoped',
      headSha: groupHead,
      completed: [{ agentId: 'new-path', headSha: groupHead }],
      unfinished: [{ agentId: 'old-path', reason: 'mismatched_receipt' }],
    });
    expect(specialist.mock.calls.map(([request]) => request.agentId)).toEqual([
      'new-path',
      'old-path',
    ]);
    expect(writer.create).not.toHaveBeenCalled();
  });

  it('marks a receipt with a throwing identity getter as failed work', async () => {
    const specialist = vi.fn(async ({ agentId, headSha }) => {
      if (agentId === 'new-path') {
        return {
          get agentId(): string {
            throw new Error('unreadable identity');
          },
          headSha,
        };
      }
      return { agentId, headSha };
    });
    const { execute } = fixture(specialist);

    await expect(execute(comparison, delivery, source)).resolves.toMatchObject({
      kind: 'scoped',
      completed: [{ agentId: 'old-path', headSha: groupHead }],
      unfinished: [{ agentId: 'new-path', reason: 'failed' }],
    });
  });

  it('keeps earlier completed work when cancellation follows its success', async () => {
    const controller = new AbortController();
    const specialist = vi.fn(async ({ agentId, headSha }) => {
      if (agentId === 'old-path') controller.abort();
      return { agentId, headSha };
    });
    const { execute } = fixture(specialist);

    await expect(execute(comparison, delivery, source, controller.signal)).resolves.toEqual({
      kind: 'scoped',
      headSha: groupHead,
      completed: [{ agentId: 'new-path', headSha: groupHead }],
      unfinished: [{ agentId: 'old-path', reason: 'cancelled' }],
    });
    expect(specialist).toHaveBeenCalledTimes(2);
  });
});
