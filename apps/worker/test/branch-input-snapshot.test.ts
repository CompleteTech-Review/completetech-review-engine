import { describe, expect, it, vi } from 'vitest';
import {
  replayWorkflowGraph,
  type WorkflowCompletionLedger,
  type WorkflowDocument,
} from '@ctr/core';
import {
  dispatchWorkflowBranch,
  type WorkflowBranchDispatchInput,
} from '../src/branch-dispatch.js';

const digestA = 'a'.repeat(64);
const digestB = 'b'.repeat(64);

const document: WorkflowDocument = {
  schemaVersion: 1,
  key: 'review',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    { id: 'fork', type: 'parallel_branch', dependsOn: ['start'], config: { maxConcurrency: 1 } },
    { id: 'a', type: 'routing', dependsOn: ['fork'], config: { preset: 'a' } },
    { id: 'b', type: 'routing', dependsOn: ['fork'], config: { preset: 'b' } },
    {
      id: 'join',
      type: 'consensus',
      dependsOn: ['fork', 'a', 'b'],
      config: { strategy: 'all' },
    },
    { id: 'end', type: 'finish', dependsOn: ['join'], config: {} },
  ],
};

const success = (nodeId: string) => ({ nodeId, status: 'succeeded' as const });
const ledgerFor = (
  contentDigest: string,
  records: WorkflowCompletionLedger['records'] = [success('start')],
): WorkflowCompletionLedger => ({ key: 'review', version: 1, contentDigest, records });

function deferred<T = string>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('branch dispatch input snapshot', () => {
  it('keeps subsequent children on the original run snapshot when the caller reuses the request object', async () => {
    const firstChild = deferred<string>();
    const routerA = vi.fn(({ preset }: { preset: string }) =>
      preset === 'a' ? firstChild.promise : 'B',
    );
    const routerB = vi.fn(() => 'wrong-router');
    const joinA = vi.fn(() => 'joined-A');
    const joinB = vi.fn(() => 'joined-B');
    const copyA = vi.fn((value: unknown) => structuredClone(value));
    const copyB = vi.fn((value: unknown) => structuredClone(value));
    const originalController = new AbortController();
    const replacementController = new AbortController();
    replacementController.abort();
    const handlers: NonNullable<WorkflowBranchDispatchInput['handlers']> = {
      parallel_branch: () => 'fork',
      consensus: joinA,
    };
    const event = { type: 'pull_request' as const, admitted: true as const };

    const request: WorkflowBranchDispatchInput = {
      document,
      contentDigest: digestA,
      ledger: ledgerFor(digestA),
      nodeId: 'fork',
      event,
      outputs: { start: 'start' },
      copyOutput: copyA,
      router: routerA,
      handlers,
      signal: originalController.signal,
    };

    const run = dispatchWorkflowBranch(request);
    await tick();
    expect(routerA.mock.calls.map(([arg]) => arg.preset)).toEqual(['a']);

    // Mutate every dispatch field and handler slot on the caller-owned objects before child a settles.
    request.contentDigest = digestB;
    request.signal = replacementController.signal;
    (event as { admitted: boolean }).admitted = false;
    request.event = { type: 'pull_request', admitted: true };
    request.router = routerB;
    request.copyOutput = copyB;
    handlers.consensus = joinB;
    request.handlers = {
      parallel_branch: () => 'wrong-fork',
      consensus: joinB,
    };

    firstChild.resolve('A');
    const result = await run;

    expect(routerA.mock.calls.map(([arg]) => arg.preset)).toEqual(['a', 'b']);
    expect(routerB).not.toHaveBeenCalled();
    expect(joinA).toHaveBeenCalledOnce();
    expect(joinB).not.toHaveBeenCalled();
    expect(copyA).toHaveBeenCalled();
    expect(copyB).not.toHaveBeenCalled();
    expect(result.cancelled).toBe(false);
    expect(result.unavailable).toEqual([]);
    expect(result.errors).toEqual([]);
    expect(result.ledger.contentDigest).toBe(digestA);
    expect(result.ledger.records.map((r) => r.nodeId)).toEqual(['a', 'b', 'fork', 'join', 'start']);
    expect(result.outputs).toMatchObject({ a: 'A', b: 'B', join: 'joined-A' });
    expect(replayWorkflowGraph(document, digestA, result.ledger).completed).toEqual(
      expect.arrayContaining(['start', 'fork', 'a', 'b', 'join']),
    );
  });

  it('preserves live abort semantics on the original signal and drains started work after request.signal is replaced', async () => {
    const firstChild = deferred<string>();
    const routerA = vi.fn(({ preset }: { preset: string }) =>
      preset === 'a' ? firstChild.promise : 'B',
    );
    const routerB = vi.fn(() => 'wrong-router');
    const originalController = new AbortController();
    const replacementController = new AbortController();

    const request: WorkflowBranchDispatchInput = {
      document,
      contentDigest: digestA,
      ledger: ledgerFor(digestA),
      nodeId: 'fork',
      event: { type: 'pull_request', admitted: true },
      outputs: { start: 'start' },
      copyOutput: structuredClone,
      router: routerA,
      handlers: { parallel_branch: () => 'fork', consensus: () => 'joined' },
      signal: originalController.signal,
    };

    const run = dispatchWorkflowBranch(request);
    await tick();
    expect(routerA.mock.calls.map(([arg]) => arg.preset)).toEqual(['a']);

    request.signal = replacementController.signal;
    request.contentDigest = digestB;
    request.router = routerB;

    originalController.abort();
    firstChild.resolve('A');
    const result = await run;

    expect(routerA).toHaveBeenCalledTimes(1);
    expect(routerB).not.toHaveBeenCalled();
    expect(result.cancelled).toBe(true);
    expect(result.ledger.contentDigest).toBe(digestA);
    expect(result.ledger.records.map((r) => r.nodeId)).toEqual(['a', 'fork', 'start']);
    expect(result.outputs).toMatchObject({ a: 'A', fork: 'fork', start: 'start' });
    const replayed = replayWorkflowGraph(document, digestA, result.ledger);
    expect(replayed.completed).toEqual(expect.arrayContaining(['start', 'fork', 'a']));
    expect(replayed.ready).toContain('b');
  });

  it('keeps unavailable handling, dependency copying and sorted output order after mutation', async () => {
    const branchStarted = deferred<string>();
    const routerLate = vi.fn(() => 'late-router');
    const request: WorkflowBranchDispatchInput = {
      document,
      contentDigest: digestA,
      ledger: ledgerFor(digestA),
      nodeId: 'fork',
      event: { type: 'pull_request', admitted: true },
      outputs: { start: 'start' },
      copyOutput: structuredClone,
      handlers: { parallel_branch: () => branchStarted.promise },
    };

    const run = dispatchWorkflowBranch(request);
    await tick();
    request.router = routerLate;
    request.contentDigest = digestB;
    branchStarted.resolve('fork');
    const result = await run;

    expect(routerLate).not.toHaveBeenCalled();
    expect(result.unavailable).toEqual(['a', 'b']);
    expect(result.errors).toEqual([]);
    expect(result.ledger.contentDigest).toBe(digestA);
    expect(result.ledger.records.map((r) => r.nodeId)).toEqual(['fork', 'start']);
  });
});
