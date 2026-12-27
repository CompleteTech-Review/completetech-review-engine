import { describe, expect, it, vi } from 'vitest';
import {
  replayWorkflowGraph,
  type WorkflowDocument,
  type WorkflowCompletionLedger,
} from '@ctr/core';
import { dispatchWorkflowBranch } from '../src/branch-dispatch.js';

const digest = 'a'.repeat(64);
const document: WorkflowDocument = {
  schemaVersion: 1,
  key: 'review',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    { id: 'fork', type: 'parallel_branch', dependsOn: ['start'], config: { maxConcurrency: 2 } },
    ...['a', 'b', 'c'].map((id) => ({
      id,
      type: 'routing' as const,
      dependsOn: ['fork'],
      config: { preset: id },
    })),
    {
      id: 'join',
      type: 'consensus',
      dependsOn: ['fork', 'a', 'b', 'c'],
      config: { strategy: 'all' },
    },
    { id: 'end', type: 'finish', dependsOn: ['join'], config: {} },
  ],
};
const success = (nodeId: string) => ({ nodeId, status: 'succeeded' as const });
const ledger = (
  records: WorkflowCompletionLedger['records'] = [success('start')],
): WorkflowCompletionLedger => ({ key: 'review', version: 1, contentDigest: digest, records });
const base = () => ({
  document,
  contentDigest: digest,
  ledger: ledger(),
  nodeId: 'fork',
  event: { type: 'pull_request' as const, admitted: true as const },
  outputs: { start: 'start' },
  copyOutput: structuredClone,
  handlers: { parallel_branch: () => 'fork', consensus: () => 'joined' },
});
function deferred() {
  let resolve!: (value: string) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<string>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('branch dispatch', () => {
  it('bounds concurrency, replays reversed results and waits for all join dependencies', async () => {
    const tasks = { a: deferred(), b: deferred(), c: deferred() };
    const router = vi.fn(
      ({ preset }: { preset: string }) => tasks[preset as keyof typeof tasks].promise,
    );
    const join = vi.fn(() => 'joined');
    const run = dispatchWorkflowBranch({
      ...base(),
      router,
      handlers: { ...base().handlers, consensus: join },
    });
    await tick();
    expect(router.mock.calls.map(([x]) => x.preset)).toEqual(['a', 'b']);
    tasks.b.resolve('B');
    await tick();
    expect(router.mock.calls.map(([x]) => x.preset)).toEqual(['a', 'b', 'c']);
    tasks.c.resolve('C');
    await tick();
    expect(join).not.toHaveBeenCalled();
    tasks.a.resolve('A');
    const result = await run;
    expect(join).toHaveBeenCalledOnce();
    expect(result.ledger.records.map((r) => r.nodeId)).toEqual([
      'a',
      'b',
      'c',
      'fork',
      'join',
      'start',
    ]);
    expect(result.outputs).toMatchObject({ a: 'A', b: 'B', c: 'C', join: 'joined' });
  });
  it('preserves successful siblings when one fails and prevents a shared join', async () => {
    const tasks = { a: deferred(), b: deferred(), c: deferred() };
    const join = vi.fn();
    const run = dispatchWorkflowBranch({
      ...base(),
      router: ({ preset }) => tasks[preset as keyof typeof tasks].promise,
      handlers: { ...base().handlers, consensus: join },
    });
    await tick();
    tasks.b.reject(new Error('private'));
    await tick();
    tasks.c.resolve('C');
    tasks.a.resolve('A');
    const result = await run;
    expect(result.ledger.records).toContainEqual({ nodeId: 'b', status: 'failed' });
    expect(result.outputs).toMatchObject({ a: 'A', c: 'C' });
    expect(join).not.toHaveBeenCalled();
    expect(replayWorkflowGraph(document, digest, result.ledger).prevented).toContain('join');
  });
  it('restarts partial history without repeating completed work and respects other dependencies', async () => {
    const router = vi.fn(({ preset }: { preset: string }) => preset);
    const result = await dispatchWorkflowBranch({
      ...base(),
      ledger: ledger([success('start'), success('fork'), success('a')]),
      outputs: { start: 'start', fork: 'fork', a: 'A' },
      router,
    });
    expect(router.mock.calls.map(([x]) => x.preset)).toEqual(['b', 'c']);
    expect(result.ledger.records).toContainEqual(success('join'));
  });
  it('stops starting children after cancellation while collecting in-flight results', async () => {
    const controller = new AbortController();
    const task = deferred();
    const router = vi.fn(() => task.promise);
    const run = dispatchWorkflowBranch({ ...base(), router, signal: controller.signal });
    await tick();
    controller.abort();
    task.resolve('ok');
    const result = await run;
    expect(router).toHaveBeenCalledTimes(2);
    expect(result.ledger.records.map((r) => r.nodeId)).toEqual(['a', 'b', 'fork', 'start']);
    expect(result.cancelled).toBe(true);
  });
  it('rejects invalid history and admission without handler effects', async () => {
    const branch = vi.fn();
    await expect(
      dispatchWorkflowBranch({
        ...base(),
        ledger: ledger([success('fork')]),
        handlers: { parallel_branch: branch },
      }),
    ).rejects.toThrow();
    await expect(
      dispatchWorkflowBranch({
        ...base(),
        event: { type: 'pull_request', admitted: false } as never,
        handlers: { parallel_branch: branch },
      }),
    ).rejects.toThrow();
    expect(branch).not.toHaveBeenCalled();
  });
  it('leaves a child waiting for a dependency outside the branch', async () => {
    const graph: WorkflowDocument = {
      ...document,
      nodes: document.nodes
        .map((node) =>
          node.id === 'c'
            ? { ...node, dependsOn: ['fork', 'external'] }
            : node.id === 'fork'
              ? node
              : node.id === 'end'
                ? node
                : node,
        )
        .concat([
          { id: 'external', type: 'routing', dependsOn: ['start'], config: { preset: 'outside' } },
        ]),
    };
    const router = vi.fn(({ preset }: { preset: string }) => preset);
    const result = await dispatchWorkflowBranch({ ...base(), document: graph, router });
    expect(router.mock.calls.map(([x]) => x.preset)).toEqual(['a', 'b']);
    expect(result.replay.waiting).toContain('c');
    expect(result.replay.completed).not.toContain('join');
  });
  it('reports a dispatch error without losing other terminal results', async () => {
    const router = vi.fn(({ preset }: { preset: string }) => preset);
    let copies = 0;
    const result = await dispatchWorkflowBranch({
      ...base(),
      router,
      copyOutput: (value) => {
        if (value === 'fork' && ++copies === 1) throw new Error('copy failed');
        return structuredClone(value);
      },
    });
    expect(router).toHaveBeenCalledTimes(2);
    expect(result.errors).toEqual(['a']);
    expect(result.ledger.records).toContainEqual(success('b'));
    expect(result.ledger.records).toContainEqual(success('c'));
    expect(result.replay.completed).not.toContain('join');
  });
  it('does not start a pre-cancelled branch and reports unavailable work', async () => {
    const controller = new AbortController();
    controller.abort();
    const handler = vi.fn();
    const cancelled = await dispatchWorkflowBranch({
      ...base(),
      signal: controller.signal,
      handlers: { parallel_branch: handler },
    });
    expect(handler).not.toHaveBeenCalled();
    expect(cancelled.ledger.records).toEqual([success('start')]);
    const unavailable = await dispatchWorkflowBranch({ ...base(), handlers: {} });
    expect(unavailable.unavailable).toEqual(['fork']);
    expect(unavailable.replay.completed).not.toContain('join');
  });
});
