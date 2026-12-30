import { describe, expect, it, vi } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  type CheckRunRecord,
  type CheckRunWriter,
} from '../src/check-run.js';
import {
  createMergeGroupScopedExecution,
  type MergeGroupSpecialistReceipt,
  type MergeGroupSpecialistRequest,
} from '../src/merge-group-scoped-execution.js';

const prHead = 'a'.repeat(40);
const prTree = 'b'.repeat(40);
const baseSha = 'c'.repeat(40);
const groupA = 'd'.repeat(40);
const groupATree = 'e'.repeat(40);
const groupB = 'f'.repeat(40);
const groupBTree = '1'.repeat(40);
const digest = '2'.repeat(64);
const inputs = {
  baseSha,
  effectivePolicyDigest: '3'.repeat(64),
  reviewInputsDigest: '4'.repeat(64),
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

  return {
    writer,
    execute: createMergeGroupScopedExecution(writer, 'https://app.example.test', async () => {
      throw new Error('specialist callback not configured');
    }),
  };
}

function source(headSha: string, treeSha: string) {
  return {
    installationId: 1,
    repositoryId: 2,
    pullRequestNumber: 3,
    runId: 'run-common-pr',
    prHeadSha: prHead,
    prTreeSha: prTree,
    mergeGroupHeadSha: headSha,
    mergeGroupTreeSha: treeSha,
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
}

function comparison(headSha: string, treeSha: string, changedPath: string) {
  return {
    baseSha,
    headSha,
    prHeadSha: prHead,
    prTreeSha: prTree,
    mergeGroupTreeSha: treeSha,
    changes: [{ path: changedPath }],
    agents: [
      { id: 'shared', paths: ['deps/a.lock', 'deps/b.lock'] },
      { id: 'only-a', paths: ['deps/a.lock'] },
      { id: 'only-b', paths: ['deps/b.lock'] },
    ],
    reviewedContextDigest: digest,
    groupContextDigest: digest,
  };
}

interface PendingCall {
  readonly request: MergeGroupSpecialistRequest;
  readonly resolve: (receipt: MergeGroupSpecialistReceipt) => void;
}

function deferredSpecialist() {
  const calls: PendingCall[] = [];
  let onCall: (() => void) | undefined;
  const specialist = vi.fn(
    (request: MergeGroupSpecialistRequest) =>
      new Promise<MergeGroupSpecialistReceipt>((resolve) => {
        calls.push({ request, resolve });
        onCall?.();
        onCall = undefined;
      }),
  );
  return {
    calls,
    specialist,
    async until(count: number) {
      while (calls.length < count) await new Promise<void>((resolve) => (onCall = resolve));
    },
  };
}

describe('merge group overlapping execution replay', () => {
  it('keeps overlapping plans, receipts and cancellation scoped to each group head', async () => {
    const { writer } = fixture();
    const pending = deferredSpecialist();
    const execute = createMergeGroupScopedExecution(
      writer,
      'https://app.example.test',
      pending.specialist,
    );
    const controllerB = new AbortController();
    const deliveryA = {
      action: 'checks_requested' as const,
      installationId: 1,
      repositoryId: 2,
      headSha: groupA,
    };
    const deliveryB = { ...deliveryA, headSha: groupB };

    const runA = execute(
      comparison(groupA, groupATree, 'deps/a.lock'),
      deliveryA,
      source(groupA, groupATree),
    );
    const runB = execute(
      comparison(groupB, groupBTree, 'deps/b.lock'),
      deliveryB,
      source(groupB, groupBTree),
      controllerB.signal,
    );
    await pending.until(2);
    expect(pending.calls.map(({ request }) => [request.agentId, request.headSha])).toEqual([
      ['only-a', groupA],
      ['only-b', groupB],
    ]);

    // Finish both unique calls in an interleaved order; each run then awaits shared.
    pending.calls[1]!.resolve({ agentId: 'only-b', headSha: groupB });
    await pending.until(3);
    expect(pending.calls[2]!.request).toMatchObject({ agentId: 'shared', headSha: groupB });
    pending.calls[0]!.resolve({ agentId: 'only-a', headSha: groupA });
    await pending.until(4);
    expect(pending.calls[3]!.request).toMatchObject({ agentId: 'shared', headSha: groupA });

    // Cancel B only while its shared callback is pending. A keeps progressing.
    controllerB.abort();
    pending.calls[2]!.resolve({ agentId: 'shared', headSha: groupB });
    pending.calls[3]!.resolve({ agentId: 'shared', headSha: groupB });
    const [resultA, resultB] = await Promise.all([runA, runB]);
    expect(resultA).toEqual({
      kind: 'scoped',
      headSha: groupA,
      completed: [{ agentId: 'only-a', headSha: groupA }],
      unfinished: [{ agentId: 'shared', reason: 'mismatched_receipt' }],
    });
    expect(resultB).toEqual({
      kind: 'scoped',
      headSha: groupB,
      completed: [{ agentId: 'only-b', headSha: groupB }],
      unfinished: [{ agentId: 'shared', reason: 'cancelled' }],
    });
    expect(pending.specialist).toHaveBeenCalledTimes(4);
    expect(writer.create).not.toHaveBeenCalled();
    expect(writer.get).not.toHaveBeenCalled();
    expect(writer.update).not.toHaveBeenCalled();

    // With both scoped runs settled, unchanged-tree reuse makes no model call.
    const callCount = pending.specialist.mock.calls.length;
    const reuse = await execute(
      {
        ...comparison(groupA, prTree, 'deps/unrelated.lock'),
        prTreeSha: prTree,
      },
      deliveryA,
      { ...source(groupA, prTree), mergeGroupTreeSha: prTree },
    );
    expect(reuse.kind).toBe('published');
    expect(pending.specialist).toHaveBeenCalledTimes(callCount);
  });
});
