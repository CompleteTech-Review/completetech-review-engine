import { describe, expect, it, vi } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  type CheckRunRecord,
  type CheckRunWriter,
  type CheckRunCreateRequest,
  type CheckRunUpdateRequest,
} from '../src/check-run.js';
import { createMergeGroupScopedExecution } from '../src/merge-group-scoped-execution.js';

const dashboard = 'https://app.example.test';
const prHead = 'a'.repeat(40);
const tree = 'b'.repeat(40);
const inputs = {
  baseSha: 'c'.repeat(40),
  effectivePolicyDigest: 'd'.repeat(64),
  reviewInputsDigest: 'e'.repeat(64),
};

type Pending =
  | { kind: 'create'; request: CheckRunCreateRequest; resolve: () => void; reject: () => void }
  | {
      kind: 'get';
      id: number;
      resolve: () => void;
      reject: () => void;
    }
  | {
      kind: 'update';
      id: number;
      request: CheckRunUpdateRequest;
      resolve: () => void;
      reject: () => void;
    };

function controlledWriter() {
  const records = new Map<number, CheckRunRecord>();
  const pending: Pending[] = [];
  const history: Pending[] = [];
  const listeners = new Set<() => void>();
  let nextId = 100;

  function enqueue<T extends Pending>(operation: Omit<T, 'resolve' | 'reject'>) {
    return new Promise<void>((resolve, reject) => {
      const entry = {
        ...operation,
        resolve: () => resolve(),
        reject: () => reject(new Error('controlled uncertain write')),
      } as T;
      pending.push(entry);
      history.push(entry);
      for (const listener of listeners) listener();
    });
  }

  const writer: CheckRunWriter = {
    create: vi.fn(async (request) => {
      await enqueue<Extract<Pending, { kind: 'create' }>>({ kind: 'create', request });
      const record: CheckRunRecord = {
        id: nextId++,
        name: request.name,
        headSha: request.head_sha,
        externalId: request.external_id,
        status: 'queued',
        conclusion: null,
        detailsUrl: request.details_url,
      };
      records.set(record.id, record);
      return record;
    }),
    get: vi.fn(async (id) => {
      await enqueue<Extract<Pending, { kind: 'get' }>>({ kind: 'get', id });
      const record = records.get(id);
      if (!record) throw new Error(`unknown check ${id}`);
      return record;
    }),
    update: vi.fn(async (id, request) => {
      await enqueue<Extract<Pending, { kind: 'update' }>>({ kind: 'update', id, request });
      const old = records.get(id);
      if (!old) throw new Error(`unknown check ${id}`);
      const record: CheckRunRecord = {
        ...old,
        status: request.status,
        conclusion: request.status === 'completed' ? request.conclusion : null,
      };
      records.set(id, record);
      return record;
    }),
  };

  return {
    writer,
    pending,
    history,
    async next(predicate: (operation: Pending) => boolean) {
      for (;;) {
        const operation = pending.find(predicate);
        if (operation) return operation;
        await new Promise<void>((resolve) => {
          const listener = () => {
            listeners.delete(listener);
            resolve();
          };
          listeners.add(listener);
        });
      }
    },
    release(operation: Pending) {
      pending.splice(pending.indexOf(operation), 1);
      operation.resolve();
    },
    fail(operation: Pending) {
      pending.splice(pending.indexOf(operation), 1);
      operation.reject();
    },
  };
}

function request(headSha: string, runId: string, conclusion: 'success' | 'failure') {
  const delivery = {
    action: 'checks_requested' as const,
    installationId: 1,
    repositoryId: 2,
    headSha,
  };
  const source = {
    installationId: 1,
    repositoryId: 2,
    pullRequestNumber: 3,
    runId,
    prHeadSha: prHead,
    prTreeSha: tree,
    mergeGroupHeadSha: headSha,
    mergeGroupTreeSha: tree,
    reviewedInputs: inputs,
    mergeGroupInputs: inputs,
    check: {
      name: AGGREGATE_CHECK_NAME,
      head_sha: prHead,
      status: 'completed' as const,
      conclusion,
      output: { title: runId, summary: `Summary ${runId}`, text: `Details ${runId}` },
    },
  };
  const comparison = {
    baseSha: inputs.baseSha,
    headSha,
    prHeadSha: prHead,
    prTreeSha: tree,
    mergeGroupTreeSha: tree,
    changes: [{ path: 'unrelated.txt' }],
    agents: [{ id: 'specialist', paths: ['src/reviewed.ts'] }],
    reviewedContextDigest: 'f'.repeat(64),
    groupContextDigest: 'f'.repeat(64),
  };
  return { comparison, delivery, source };
}

function is(op: Pending, kind: Pending['kind'], id?: number) {
  if (op.kind !== kind) return false;
  return id === undefined || ('id' in op && op.id === id);
}

async function completeToStart(
  harness: ReturnType<typeof controlledWriter>,
  firstHead: string,
  secondHead: string,
  releaseStarts = true,
) {
  const creates = await Promise.all([
    harness.next((op) => op.kind === 'create' && op.request.head_sha === firstHead),
    harness.next((op) => op.kind === 'create' && op.request.head_sha === secondHead),
  ]);
  creates.forEach((op) => harness.release(op));
  const ids = creates.map((op) =>
    op.kind === 'create' ? 100 + (op.request.head_sha === secondHead ? 1 : 0) : 0,
  );
  const reads = await Promise.all(ids.map((id) => harness.next((op) => is(op, 'get', id))));
  reads.forEach((op) => harness.release(op));
  const starts = await Promise.all(ids.map((id) => harness.next((op) => is(op, 'update', id))));
  if (releaseStarts) starts.forEach((op) => harness.release(op));
  return ids;
}

describe('retained merge reporter interleaving', () => {
  it('keeps overlapping heads and a duplicate pending head isolated through reverse completion', async () => {
    const harness = controlledWriter();
    const specialist = vi.fn(async () => ({ agentId: 'specialist', headSha: '' }));
    const execute = createMergeGroupScopedExecution(harness.writer, dashboard, specialist);
    const headA = '1'.repeat(40);
    const headB = '2'.repeat(40);
    const a = request(headA, 'run-a', 'success');
    const b = request(headB, 'run-b', 'failure');
    const runA = execute(a.comparison, a.delivery, a.source);
    const runB = execute(b.comparison, b.delivery, b.source);
    const creates = await Promise.all([
      harness.next((op) => op.kind === 'create' && op.request.head_sha === headA),
      harness.next((op) => op.kind === 'create' && op.request.head_sha === headB),
    ]);
    const duplicate = await execute(a.comparison, a.delivery, a.source);
    expect(duplicate).toMatchObject({ kind: 'rejected' });
    expect(harness.writer.create).toHaveBeenCalledTimes(2);
    expect(creates.map((op) => op.kind === 'create' && op.request)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: AGGREGATE_CHECK_NAME,
          head_sha: headA,
          external_id: 'run:run-a',
          details_url: `${dashboard}/dashboard/runs/run-a`,
        }),
        expect.objectContaining({
          name: AGGREGATE_CHECK_NAME,
          head_sha: headB,
          external_id: 'run:run-b',
          details_url: `${dashboard}/dashboard/runs/run-b`,
        }),
      ]),
    );
    creates.forEach((op) => harness.release(op));

    const ids = new Map<string, number>();
    for (const op of creates)
      if (op.kind === 'create') ids.set(op.request.head_sha, 100 + creates.indexOf(op));
    const reads = await Promise.all(
      [...ids.values()].map((id) => harness.next((op) => is(op, 'get', id))),
    );
    reads.forEach((op) => harness.release(op));
    const starts = await Promise.all(
      [...ids.values()].map((id) => harness.next((op) => is(op, 'update', id))),
    );
    starts.forEach((op) => harness.release(op));
    const finalReads = await Promise.all(
      [...ids.values()].map((id) => harness.next((op) => is(op, 'get', id))),
    );
    finalReads.forEach((op) => harness.release(op));
    const finals = await Promise.all(
      [...ids.values()].map((id) => harness.next((op) => is(op, 'update', id))),
    );
    const byHead = (head: string) =>
      finals.find(
        (op) =>
          op.kind === 'update' &&
          op.request.details_url.endsWith(head === headA ? 'run-a' : 'run-b'),
      )!;
    harness.release(byHead(headB));
    harness.release(byHead(headA));

    const [resultA, resultB] = await Promise.all([runA, runB]);
    expect(resultA).toMatchObject({
      kind: 'published',
      headSha: headA,
      check: { id: ids.get(headA), headSha: headA, conclusion: 'success' },
    });
    expect(resultB).toMatchObject({
      kind: 'published',
      headSha: headB,
      check: { id: ids.get(headB), headSha: headB, conclusion: 'failure' },
    });
    expect(
      finals.map((op) =>
        op.kind === 'update' && op.request.status === 'completed' ? op.request.conclusion : null,
      ),
    ).toEqual(['success', 'failure']);
    expect(
      finals.map((op) =>
        op.kind === 'update' && op.request.status === 'completed'
          ? [op.request.details_url, op.request.output.title]
          : null,
      ),
    ).toEqual([
      [`${dashboard}/dashboard/runs/run-a`, 'run-a'],
      [`${dashboard}/dashboard/runs/run-b`, 'run-b'],
    ]);
    expect(specialist).not.toHaveBeenCalled();
  });

  it('stops one head after an uncertain in-progress update while another completes', async () => {
    const harness = controlledWriter();
    const specialist = vi.fn(async () => ({ agentId: 'specialist', headSha: '' }));
    const execute = createMergeGroupScopedExecution(harness.writer, dashboard, specialist);
    const headA = '3'.repeat(40);
    const headB = '4'.repeat(40);
    const a = request(headA, 'run-c', 'failure');
    const b = request(headB, 'run-d', 'success');
    const runA = execute(a.comparison, a.delivery, a.source);
    const runB = execute(b.comparison, b.delivery, b.source);
    const [idA, idB] = await completeToStart(harness, headA, headB, false);
    const inProgressUpdates = await Promise.all([
      harness.next((op) => is(op, 'update', idA)),
      harness.next((op) => is(op, 'update', idB)),
    ]);
    expect(
      inProgressUpdates.every((op) => op.kind === 'update' && op.request.status === 'in_progress'),
    ).toBe(true);
    const uncertain = inProgressUpdates.find((op) => op.kind === 'update' && op.id === idA)!;
    const independent = inProgressUpdates.find((op) => op.kind === 'update' && op.id === idB)!;
    harness.fail(uncertain);
    harness.release(independent);

    const completionReadB = await harness.next((op) => is(op, 'get', idB));
    harness.release(completionReadB);
    const completionB = await harness.next((op) => is(op, 'update', idB));
    expect(completionB.kind === 'update' && completionB.request.status).toBe('completed');
    harness.release(completionB);

    await expect(runA).resolves.toMatchObject({ kind: 'write_uncertain', headSha: headA });
    await expect(runB).resolves.toMatchObject({
      kind: 'published',
      headSha: headB,
      check: { id: idB, conclusion: 'success' },
    });
    const beforeDuplicate = harness.pending.length;
    await expect(execute(a.comparison, a.delivery, a.source)).resolves.toMatchObject({
      kind: 'rejected',
    });
    expect(harness.pending).toHaveLength(beforeDuplicate);
    expect(harness.writer.create).toHaveBeenCalledTimes(2);
    expect(harness.pending.some((op) => 'id' in op && op.id === idA)).toBe(false);
    expect(harness.history.filter((op) => op.kind === 'get' && op.id === idA)).toHaveLength(1);
    expect(harness.history.filter((op) => op.kind === 'update' && op.id === idA)).toHaveLength(1);
    expect(specialist).not.toHaveBeenCalled();
  });
});
