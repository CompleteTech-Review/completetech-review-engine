import { describe, expect, it, vi } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  type CheckRunRecord,
  type CheckRunWriter,
} from '../src/check-run.js';
import {
  createMergeGroupScopedExecution,
  type MergeGroupBindingReader,
  type MergeGroupCurrentBinding,
  type MergeGroupSpecialist,
} from '../src/merge-group-scoped-execution.js';

const prHead = 'a'.repeat(40);
const groupHead = 'b'.repeat(40);
const movedHead = '9'.repeat(40);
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
const expectedBinding: MergeGroupCurrentBinding = {
  installationId: delivery.installationId,
  repositoryId: delivery.repositoryId,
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

function createWriter(): CheckRunWriter {
  let current: CheckRunRecord;
  return {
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
}

function fixture(specialist: MergeGroupSpecialist, readCurrentBinding?: MergeGroupBindingReader) {
  const writer = createWriter();
  const options = readCurrentBinding ? { readCurrentBinding } : undefined;
  return {
    writer,
    execute: createMergeGroupScopedExecution(
      writer,
      'https://app.example.test',
      specialist,
      options,
    ),
  };
}

describe('scoped merge-group current-head guard', () => {
  it('completes all selected agents when the authoritative binding stays stable', async () => {
    const readCurrentBinding = vi.fn<MergeGroupBindingReader>(async (expected) => {
      expect(Object.isFrozen(expected)).toBe(true);
      expect(expected).toEqual(expectedBinding);
      return { ...expectedBinding };
    });
    const specialist = vi.fn<MergeGroupSpecialist>(async ({ agentId, headSha }) => ({
      agentId,
      headSha,
    }));
    const { execute, writer } = fixture(specialist, readCurrentBinding);

    const result = await execute(comparison, delivery, source);
    expect(result).toEqual({
      kind: 'scoped',
      headSha: groupHead,
      completed: [
        { agentId: 'new-path', headSha: groupHead },
        { agentId: 'old-path', headSha: groupHead },
      ],
      unfinished: [],
    });
    expect(readCurrentBinding).toHaveBeenCalledTimes(4);
    expect(specialist).toHaveBeenCalledTimes(2);
    expect(writer.create).not.toHaveBeenCalled();
  });

  it('rejects the first receipt and stops launching work when the head changes during the first callback', async () => {
    let currentHead = groupHead;
    const readCurrentBinding = vi.fn<MergeGroupBindingReader>(async () => ({
      installationId: delivery.installationId,
      repositoryId: delivery.repositoryId,
      headSha: currentHead,
    }));
    const specialist = vi.fn<MergeGroupSpecialist>(async ({ agentId, headSha }) => {
      currentHead = movedHead;
      return { agentId, headSha };
    });
    const { execute, writer } = fixture(specialist, readCurrentBinding);

    await expect(execute(comparison, delivery, source)).resolves.toEqual({
      kind: 'scoped',
      headSha: groupHead,
      completed: [],
      unfinished: [
        { agentId: 'new-path', reason: 'binding_changed' },
        { agentId: 'old-path', reason: 'binding_changed' },
      ],
    });
    expect(specialist).toHaveBeenCalledTimes(1);
    expect(readCurrentBinding).toHaveBeenCalledTimes(2);
    expect(writer.create).not.toHaveBeenCalled();
  });

  it('refuses to launch specialists when repositoryId mismatches', async () => {
    const readCurrentBinding = vi.fn<MergeGroupBindingReader>(async () => ({
      installationId: delivery.installationId,
      repositoryId: delivery.repositoryId + 1,
      headSha: groupHead,
    }));
    const specialist = vi.fn<MergeGroupSpecialist>(async ({ agentId, headSha }) => ({
      agentId,
      headSha,
    }));
    const { execute, writer } = fixture(specialist, readCurrentBinding);

    await expect(execute(comparison, delivery, source)).resolves.toEqual({
      kind: 'scoped',
      headSha: groupHead,
      completed: [],
      unfinished: [
        { agentId: 'new-path', reason: 'binding_changed' },
        { agentId: 'old-path', reason: 'binding_changed' },
      ],
    });
    expect(specialist).not.toHaveBeenCalled();
    expect(readCurrentBinding).toHaveBeenCalledTimes(1);
    expect(writer.create).not.toHaveBeenCalled();
  });

  it('refuses to launch specialists when installationId mismatches', async () => {
    const readCurrentBinding = vi.fn<MergeGroupBindingReader>(async () => ({
      installationId: delivery.installationId + 1,
      repositoryId: delivery.repositoryId,
      headSha: groupHead,
    }));
    const specialist = vi.fn<MergeGroupSpecialist>(async ({ agentId, headSha }) => ({
      agentId,
      headSha,
    }));
    const { execute, writer } = fixture(specialist, readCurrentBinding);

    await expect(execute(comparison, delivery, source)).resolves.toEqual({
      kind: 'scoped',
      headSha: groupHead,
      completed: [],
      unfinished: [
        { agentId: 'new-path', reason: 'binding_changed' },
        { agentId: 'old-path', reason: 'binding_changed' },
      ],
    });
    expect(specialist).not.toHaveBeenCalled();
    expect(readCurrentBinding).toHaveBeenCalledTimes(1);
    expect(writer.create).not.toHaveBeenCalled();
  });

  it('stops launching work and exposes binding_read_failed when the reader rejects', async () => {
    const readCurrentBinding = vi.fn<MergeGroupBindingReader>(async () => {
      throw new Error('authoritative reader unavailable');
    });
    const specialist = vi.fn<MergeGroupSpecialist>(async ({ agentId, headSha }) => ({
      agentId,
      headSha,
    }));
    const { execute, writer } = fixture(specialist, readCurrentBinding);

    await expect(execute(comparison, delivery, source)).resolves.toEqual({
      kind: 'scoped',
      headSha: groupHead,
      completed: [],
      unfinished: [
        { agentId: 'new-path', reason: 'binding_read_failed' },
        { agentId: 'old-path', reason: 'binding_read_failed' },
      ],
    });
    expect(specialist).not.toHaveBeenCalled();
    expect(readCurrentBinding).toHaveBeenCalledTimes(1);
    expect(writer.create).not.toHaveBeenCalled();
  });

  it('does not accept a receipt when the post-callback binding read fails', async () => {
    let calls = 0;
    const readCurrentBinding = vi.fn<MergeGroupBindingReader>(async () => {
      calls++;
      if (calls === 2) throw new Error('post-call read failed');
      return { ...expectedBinding };
    });
    const specialist = vi.fn<MergeGroupSpecialist>(async ({ agentId, headSha }) => ({
      agentId,
      headSha,
    }));
    const { execute, writer } = fixture(specialist, readCurrentBinding);

    await expect(execute(comparison, delivery, source)).resolves.toEqual({
      kind: 'scoped',
      headSha: groupHead,
      completed: [],
      unfinished: [
        { agentId: 'new-path', reason: 'binding_read_failed' },
        { agentId: 'old-path', reason: 'binding_read_failed' },
      ],
    });
    expect(specialist).toHaveBeenCalledTimes(1);
    expect(readCurrentBinding).toHaveBeenCalledTimes(2);
    expect(writer.create).not.toHaveBeenCalled();
  });

  it('treats a malformed binding with a throwing getter as binding_read_failed', async () => {
    const readCurrentBinding = vi.fn<MergeGroupBindingReader>(async () => {
      return {
        installationId: delivery.installationId,
        repositoryId: delivery.repositoryId,
        get headSha(): string {
          throw new Error('getter threw');
        },
      };
    });
    const specialist = vi.fn<MergeGroupSpecialist>(async ({ agentId, headSha }) => ({
      agentId,
      headSha,
    }));
    const { execute, writer } = fixture(specialist, readCurrentBinding);

    await expect(execute(comparison, delivery, source)).resolves.toEqual({
      kind: 'scoped',
      headSha: groupHead,
      completed: [],
      unfinished: [
        { agentId: 'new-path', reason: 'binding_read_failed' },
        { agentId: 'old-path', reason: 'binding_read_failed' },
      ],
    });
    expect(specialist).not.toHaveBeenCalled();
    expect(writer.create).not.toHaveBeenCalled();
  });

  it('keeps an earlier validated completion and stops before the next call when the head moves between callbacks', async () => {
    let calls = 0;
    const readCurrentBinding = vi.fn<MergeGroupBindingReader>(async () => {
      calls++;
      return {
        ...expectedBinding,
        headSha: calls >= 3 ? movedHead : groupHead,
      };
    });
    const specialist = vi.fn<MergeGroupSpecialist>(async ({ agentId, headSha }) => ({
      agentId,
      headSha,
    }));
    const { execute, writer } = fixture(specialist, readCurrentBinding);

    await expect(execute(comparison, delivery, source)).resolves.toEqual({
      kind: 'scoped',
      headSha: groupHead,
      completed: [{ agentId: 'new-path', headSha: groupHead }],
      unfinished: [{ agentId: 'old-path', reason: 'binding_changed' }],
    });
    expect(specialist).toHaveBeenCalledTimes(1);
    expect(readCurrentBinding).toHaveBeenCalledTimes(3);
    expect(writer.create).not.toHaveBeenCalled();
  });

  it('reports cancellation when aborted during the pre-call binding check', async () => {
    const controller = new AbortController();
    const readCurrentBinding = vi.fn<MergeGroupBindingReader>(async () => {
      controller.abort();
      return { ...expectedBinding };
    });
    const specialist = vi.fn<MergeGroupSpecialist>(async ({ agentId, headSha }) => ({
      agentId,
      headSha,
    }));
    const { execute, writer } = fixture(specialist, readCurrentBinding);

    await expect(execute(comparison, delivery, source, controller.signal)).resolves.toEqual({
      kind: 'scoped',
      headSha: groupHead,
      completed: [],
      unfinished: [
        { agentId: 'new-path', reason: 'cancelled' },
        { agentId: 'old-path', reason: 'cancelled' },
      ],
    });
    expect(specialist).not.toHaveBeenCalled();
    expect(writer.create).not.toHaveBeenCalled();
  });

  it('reports cancellation when aborted during the post-call binding check', async () => {
    const controller = new AbortController();
    let calls = 0;
    const readCurrentBinding = vi.fn<MergeGroupBindingReader>(async () => {
      calls++;
      if (calls === 2) controller.abort();
      return { ...expectedBinding };
    });
    const specialist = vi.fn<MergeGroupSpecialist>(async ({ agentId, headSha }) => ({
      agentId,
      headSha,
    }));
    const { execute, writer } = fixture(specialist, readCurrentBinding);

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
    expect(writer.create).not.toHaveBeenCalled();
  });

  it('preserves equal-tree reuse without calling the binding reader or specialist', async () => {
    const readCurrentBinding = vi.fn<MergeGroupBindingReader>(async () => ({ ...expectedBinding }));
    const specialist = vi.fn<MergeGroupSpecialist>(async ({ agentId, headSha }) => ({
      agentId,
      headSha,
    }));
    const { execute, writer } = fixture(specialist, readCurrentBinding);
    const noChanges = { ...comparison, changes: [{ path: 'unrelated.txt' }] };

    await expect(execute(noChanges, delivery, source)).resolves.toMatchObject({
      kind: 'published',
      headSha: groupHead,
    });
    expect(readCurrentBinding).not.toHaveBeenCalled();
    expect(specialist).not.toHaveBeenCalled();
    expect(writer.create).toHaveBeenCalledTimes(1);
  });
});
