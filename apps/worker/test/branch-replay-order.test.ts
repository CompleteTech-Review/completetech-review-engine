import { describe, expect, it, vi } from 'vitest';
import type { WorkflowDocument, WorkflowCompletionLedger } from '@ctr/core';
import { dispatchWorkflowBranch } from '../src/branch-dispatch.js';

const digest = 'c'.repeat(64);
const document: WorkflowDocument = {
  schemaVersion: 1,
  key: 'stable-branch-output',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    { id: 'fork', type: 'parallel_branch', dependsOn: ['start'], config: { maxConcurrency: 3 } },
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
    { id: 'finish', type: 'finish', dependsOn: ['join'], config: {} },
  ],
};
const succeeded = (nodeId: string) => ({ nodeId, status: 'succeeded' as const });
const base = (
  records: WorkflowCompletionLedger['records'] = [succeeded('start')],
  outputs: Record<string, unknown> = { start: 'start', 'z-last': 'old', undef: undefined },
) => ({
  document,
  contentDigest: digest,
  ledger: { key: document.key, version: 1, contentDigest: digest, records },
  nodeId: 'fork',
  event: { type: 'pull_request' as const, admitted: true as const },
  outputs,
  copyOutput: structuredClone,
  handlers: { parallel_branch: () => 'fork', consensus: () => 'joined' },
});

function deferred() {
  let resolve!: (value: string) => void;
  const promise = new Promise<string>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('branch output replay order', () => {
  it('orders outputs identically across sibling completion schedules while keeping concurrency', async () => {
    const snapshots: Array<{ keys: string[]; json: string; ready: string[] }> = [];
    for (const order of [
      ['a', 'b', 'c'],
      ['c', 'a', 'b'],
      ['b', 'c', 'a'],
    ]) {
      const tasks = { a: deferred(), b: deferred(), c: deferred() };
      let active = 0;
      let peak = 0;
      const run = dispatchWorkflowBranch({
        ...base(),
        router: async ({ preset }) => {
          active += 1;
          peak = Math.max(peak, active);
          try {
            return await tasks[preset as keyof typeof tasks].promise;
          } finally {
            active -= 1;
          }
        },
      });
      await tick();
      expect(peak).toBe(3);
      for (const id of order) {
        tasks[id as keyof typeof tasks].resolve(id.toUpperCase());
        await tick();
      }
      const result = await run;
      expect(Object.getPrototypeOf(result.outputs)).toBeNull();
      expect(Object.hasOwn(result.outputs, 'undef')).toBe(true);
      expect(result.outputs.undef).toBeUndefined();
      snapshots.push({
        keys: Object.keys(result.outputs),
        json: JSON.stringify(result.outputs),
        ready: result.replay.ready,
      });
    }

    expect(snapshots[0]).toEqual(snapshots[1]);
    expect(snapshots[1]).toEqual(snapshots[2]);
    expect(snapshots[0]?.keys).toEqual(['a', 'b', 'c', 'fork', 'join', 'start', 'undef', 'z-last']);
  });

  it('keeps partial cancellation outputs ordered and resumes only unfinished siblings', async () => {
    const resumedDocument: WorkflowDocument = {
      ...document,
      nodes: document.nodes.map((node) =>
        node.type === 'parallel_branch' ? { ...node, config: { maxConcurrency: 2 } } : node,
      ),
    };
    const controller = new AbortController();
    const tasks = { a: deferred(), b: deferred() };
    const firstRouterCalls: string[] = [];
    const partialRun = dispatchWorkflowBranch({
      ...base([succeeded('start'), succeeded('fork')], {
        start: 'start',
        fork: 'fork',
        'z-last': 'old',
        undef: undefined,
      }),
      document: resumedDocument,
      signal: controller.signal,
      router: ({ preset }) => {
        firstRouterCalls.push(preset);
        return tasks[preset as keyof typeof tasks].promise;
      },
    });
    await tick();
    expect(firstRouterCalls).toEqual(['a', 'b']);
    controller.abort();
    tasks.b.resolve('B');
    tasks.a.resolve('A');
    const partial = await partialRun;
    expect(partial.cancelled).toBe(true);
    expect(Object.keys(partial.outputs)).toEqual(['a', 'b', 'fork', 'start', 'undef', 'z-last']);

    const resumedRouter = vi.fn(({ preset }: { preset: string }) => preset.toUpperCase());
    const resumed = await dispatchWorkflowBranch({
      ...base(partial.ledger.records, partial.outputs),
      document: resumedDocument,
      router: resumedRouter,
    });
    expect(resumedRouter.mock.calls.map(([arg]) => arg.preset)).toEqual(['c']);
    expect(Object.keys(resumed.outputs)).toEqual([
      'a',
      'b',
      'c',
      'fork',
      'join',
      'start',
      'undef',
      'z-last',
    ]);
    expect(resumed.replay.completed).toContain('join');
  });
});
