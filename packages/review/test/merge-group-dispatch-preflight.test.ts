import { describe, expect, it, vi } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  type CheckRunRecord,
  type CheckRunWriter,
} from '../src/check-run.js';
import { createMergeGroupScopedExecution } from '../src/merge-group-scoped-execution.js';

const prHead = 'a'.repeat(40);
const groupHead = 'b'.repeat(40);
const prTree = 'c'.repeat(40);
const groupTree = '9'.repeat(40);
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
  prTreeSha: prTree,
  mergeGroupHeadSha: groupHead,
  mergeGroupTreeSha: groupTree,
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
  prTreeSha: prTree,
  mergeGroupTreeSha: groupTree,
  changes: [{ path: 'src/new.ts', previousPath: 'src/old.ts' }],
  agents: [
    { id: 'old-path', paths: ['src/old.ts'] },
    { id: 'new-path', paths: ['src/new.ts'] },
    { id: 'unrelated', paths: ['docs/guide.md'] },
  ],
  reviewedContextDigest: '1'.repeat(64),
  groupContextDigest: '1'.repeat(64),
};

function fixture() {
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
  const specialist = vi.fn(async ({ agentId, headSha }) => ({ agentId, headSha }));
  return {
    writer,
    specialist,
    execute: createMergeGroupScopedExecution(writer, 'https://app.example.test', specialist),
  };
}

describe('merge group dispatch preflight', () => {
  it.each<[string, unknown]>([
    ['wrong action', { ...delivery, action: 'submitted' }],
    ['invalid installation ID', { ...delivery, installationId: 0 }],
    ['invalid source installation ID', delivery],
  ])('rejects %s before specialist or writer calls', async (label, badDelivery) => {
    const { execute, specialist, writer } = fixture();
    const badSource =
      label === 'invalid source installation ID' ? { ...source, installationId: -1 } : source;
    await expect(
      execute(comparison, badDelivery as typeof delivery, badSource),
    ).resolves.toMatchObject({
      kind: 'rejected',
    });
    expect(specialist).not.toHaveBeenCalled();
    expect(writer.create).not.toHaveBeenCalled();
    expect(writer.get).not.toHaveBeenCalled();
    expect(writer.update).not.toHaveBeenCalled();
  });

  it('rejects a completed check on a different PR head before any side effects', async () => {
    const { execute, specialist, writer } = fixture();
    await expect(
      execute(comparison, delivery, {
        ...source,
        check: { ...source.check, head_sha: '8'.repeat(40) },
      }),
    ).resolves.toMatchObject({ kind: 'rejected' });
    expect(specialist).not.toHaveBeenCalled();
    expect(writer.create).not.toHaveBeenCalled();
    expect(writer.get).not.toHaveBeenCalled();
    expect(writer.update).not.toHaveBeenCalled();
  });

  it('rejects a malformed tree before any side effects', async () => {
    const { execute, specialist, writer } = fixture();
    await expect(
      execute({ ...comparison, mergeGroupTreeSha: 'not-a-tree' }, delivery, source),
    ).resolves.toMatchObject({ kind: 'rejected' });
    expect(specialist).not.toHaveBeenCalled();
    expect(writer.create).not.toHaveBeenCalled();
    expect(writer.get).not.toHaveBeenCalled();
    expect(writer.update).not.toHaveBeenCalled();
  });

  it('dispatches both rename paths at the group head when trees differ', async () => {
    const { execute, specialist, writer } = fixture();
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
    expect(writer.create).not.toHaveBeenCalled();
    expect(writer.get).not.toHaveBeenCalled();
    expect(writer.update).not.toHaveBeenCalled();
  });
});
