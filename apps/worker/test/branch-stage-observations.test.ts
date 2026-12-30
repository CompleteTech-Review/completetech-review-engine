import { describe, expect, it } from 'vitest';
import type { WorkflowDocument, WorkflowCompletionLedger } from '@ctr/core';
import { dispatchWorkflowBranch } from '../src/branch-dispatch.js';

const digest = 'b'.repeat(64);
const document: WorkflowDocument = {
  schemaVersion: 1,
  key: 'observed-review',
  version: 3,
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
): WorkflowCompletionLedger => ({
  key: document.key,
  version: document.version,
  contentDigest: digest,
  records,
});
const base = () => ({
  document,
  contentDigest: digest,
  ledger: ledger(),
  nodeId: 'fork',
  event: { type: 'pull_request' as const, admitted: true as const },
  outputs: { start: 'start' },
  copyOutput: structuredClone,
  handlers: { parallel_branch: () => 'fork', consensus: () => 'joined' },
  observation: {
    run: { tenantId: 'tenant-1', runId: 'run-1' },
    clock: (() => {
      let t = 100;
      return () => t++;
    })(),
  },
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

describe('branch stage observations', () => {
  it('returns executed observations in node order after reverse settlement', async () => {
    const tasks = { a: deferred(), b: deferred(), c: deferred() };
    const run = dispatchWorkflowBranch({
      ...base(),
      router: ({ preset }) => tasks[preset as keyof typeof tasks].promise,
    });
    await tick();
    tasks.b.resolve('B');
    await tick();
    tasks.c.resolve('C');
    await tick();
    tasks.a.resolve('A');
    const result = await run;
    expect(result.observations?.map(({ node }) => node.id)).toEqual([
      'a',
      'b',
      'c',
      'fork',
      'join',
    ]);
    expect(result.observations?.map(({ status }) => status)).toEqual([
      'succeeded',
      'succeeded',
      'succeeded',
      'succeeded',
      'succeeded',
    ]);
    expect(result.observations?.[0]).toMatchObject({
      run: { tenantId: 'tenant-1', runId: 'run-1' },
      workflow: { key: 'observed-review', version: 3, contentDigest: digest },
      node: { id: 'a', type: 'routing' },
    });
  });

  it('records failed siblings without exposing handler text', async () => {
    const result = await dispatchWorkflowBranch({
      ...base(),
      router: ({ preset }) => {
        if (preset === 'b') throw new Error('private handler output');
        return preset;
      },
    });
    expect(result.observations?.map(({ node, status }) => [node.id, status])).toEqual([
      ['a', 'succeeded'],
      ['b', 'failed'],
      ['c', 'succeeded'],
      ['fork', 'succeeded'],
    ]);
    expect(JSON.stringify(result.observations)).not.toContain('private handler output');
  });

  it('captures the caller run identity before any handler can mutate it', async () => {
    const request = base();
    request.handlers.parallel_branch = () => {
      request.observation.run.tenantId = 'mutated';
      return 'fork';
    };
    const result = await dispatchWorkflowBranch({ ...request, router: ({ preset }) => preset });
    expect(result.observations?.every(({ run }) => run.tenantId === 'tenant-1')).toBe(true);
  });

  it('observes resumed child executions but not completed branch work', async () => {
    const result = await dispatchWorkflowBranch({
      ...base(),
      ledger: ledger([success('start'), success('fork'), success('a')]),
      outputs: { start: 'start', fork: 'fork', a: 'A' },
      router: ({ preset }) => preset,
    });
    expect(result.observations?.map(({ node }) => node.id)).toEqual(['b', 'c', 'join']);
  });

  it('keeps observations when output copying fails and records unavailable work without observations', async () => {
    const result = await dispatchWorkflowBranch({
      ...base(),
      router: ({ preset }) => ({ preset }),
      copyOutput: (value) => {
        if (
          typeof value === 'object' &&
          value !== null &&
          'preset' in value &&
          value.preset === 'a'
        ) {
          throw new Error('copy private text');
        }
        return structuredClone(value);
      },
    });
    expect(result.errors).toEqual(['a']);
    expect(result.observations?.map(({ node }) => node.id)).toEqual(['a', 'b', 'c', 'fork']);
    expect(JSON.stringify(result.observations)).not.toContain('copy private text');
    const unavailable = await dispatchWorkflowBranch({ ...base(), handlers: {} });
    expect(unavailable.unavailable).toContain('fork');
    expect(unavailable.observations).toEqual([]);
  });

  it('collects observations for in-flight work after cancellation and skips unstarted work', async () => {
    const controller = new AbortController();
    const task = deferred();
    const run = dispatchWorkflowBranch({
      ...base(),
      signal: controller.signal,
      router: () => task.promise,
    });
    await tick();
    controller.abort();
    task.resolve('done');
    const result = await run;
    expect(result.cancelled).toBe(true);
    expect(result.observations?.map(({ node }) => node.id)).toEqual(['a', 'b', 'fork']);

    const cancelled = new AbortController();
    cancelled.abort();
    const skipped = await dispatchWorkflowBranch({ ...base(), signal: cancelled.signal });
    expect(skipped.observations).toEqual([]);
  });

  it('omits the observation field when the option is not provided', async () => {
    const { observation: _observation, ...input } = base();
    const result = await dispatchWorkflowBranch({ ...input, router: ({ preset }) => preset });
    expect(Object.hasOwn(result, 'observations')).toBe(false);
  });
});
