import { describe, expect, it } from 'vitest';
import type { WorkflowDocument, WorkflowCompletionLedger } from '@ctr/core';
import { dispatchWorkflowBranch } from '../src/branch-dispatch.js';

const digest = 'b'.repeat(64);
const document: WorkflowDocument = {
  schemaVersion: 1,
  key: 'snapshot',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    { id: 'fork', type: 'parallel_branch', dependsOn: ['start'], config: { maxConcurrency: 3 } },
    ...['a', 'b'].map((id) => ({
      id,
      type: 'routing' as const,
      dependsOn: ['fork', 'start'],
      config: { preset: id },
    })),
    {
      id: 'join',
      type: 'consensus',
      dependsOn: ['fork', 'a', 'b'],
      config: { strategy: 'all' },
    },
    { id: 'finish', type: 'finish', dependsOn: ['join'], config: {} },
  ],
};
const succeeded = (nodeId: string) => ({ nodeId, status: 'succeeded' as const });
const base = () => ({
  document,
  contentDigest: digest,
  ledger: {
    key: 'snapshot',
    version: 1,
    contentDigest: digest,
    records: [succeeded('start')],
  } satisfies WorkflowCompletionLedger,
  nodeId: 'fork',
  event: { type: 'pull_request' as const, admitted: true as const },
  outputs: { start: { nested: { value: 'before' } } },
  copyOutput: structuredClone,
  handlers: { parallel_branch: () => 'fork', consensus: () => 'joined' },
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('branch output snapshots', () => {
  it('isolates a nested predecessor from a paused sibling and later caller mutation', async () => {
    const request = base();
    const entered = deferred();
    const release = deferred();
    let siblingValue: unknown;
    const run = dispatchWorkflowBranch({
      ...request,
      router: async ({ preset, dependencies }) => {
        if (preset === 'a') {
          (dependencies.start as { nested: { value: string } }).nested.value = 'changed by a';
          entered.resolve();
          await release.promise;
          return 'a';
        }
        siblingValue = (dependencies.start as { nested: { value: string } }).nested.value;
        return 'b';
      },
    });
    await entered.promise;
    request.outputs.start.nested.value = 'changed by caller';
    release.resolve();
    await run;
    expect(siblingValue).toBe('before');
  });

  it('detaches a successful handler result before a later sibling can mutate it', async () => {
    const request = base();
    const siblingEntered = deferred();
    const releaseSibling = deferred();
    const returned = { nested: { value: 'before' } };
    let joinedValue: unknown;
    const run = dispatchWorkflowBranch({
      ...request,
      router: async ({ preset }) => {
        if (preset === 'a') return returned;
        siblingEntered.resolve();
        await releaseSibling.promise;
        returned.nested.value = 'mutated by sibling';
        return 'b';
      },
      handlers: {
        ...request.handlers,
        consensus: ({ dependencies }) => {
          joinedValue = (dependencies.a as typeof returned).nested.value;
          return 'joined';
        },
      },
    });
    await siblingEntered.promise;
    await tick();
    releaseSibling.resolve();
    await run;
    expect(joinedValue).toBe('before');
  });

  it('does not record success when retaining a handler output is refused', async () => {
    const request = base();
    const refused = { value: 'untrusted' };
    const result = await dispatchWorkflowBranch({
      ...request,
      router: ({ preset }) => (preset === 'a' ? refused : 'b'),
      copyOutput: (value) => {
        if (value === refused) throw new Error('cannot copy');
        return structuredClone(value);
      },
    });
    expect(result.errors).toContain('a');
    expect(result.ledger.records).not.toContainEqual(succeeded('a'));
    expect(result.outputs).not.toHaveProperty('a');
    expect(result.replay.completed).not.toContain('join');
  });

  it('preserves explicitly present undefined outputs and hyphenated node keys', async () => {
    const graph: WorkflowDocument = {
      ...document,
      nodes: document.nodes.map((node) =>
        node.id === 'a'
          ? { ...node, id: 'a-child' }
          : node.id === 'join'
            ? { ...node, dependsOn: ['fork', 'a-child', 'b'] }
            : node,
      ),
    };
    let sawUndefined = false;
    const result = await dispatchWorkflowBranch({
      ...base(),
      document: graph,
      outputs: { start: undefined },
      router: ({ preset, dependencies }) => {
        if (preset === 'a') {
          sawUndefined = Object.hasOwn(dependencies, 'start') && dependencies.start === undefined;
        }
        return preset;
      },
    });
    expect(sawUndefined).toBe(true);
    expect(Object.hasOwn(result.outputs, 'a-child')).toBe(true);
    expect(result.outputs['a-child']).toBe('a');
  });
});
