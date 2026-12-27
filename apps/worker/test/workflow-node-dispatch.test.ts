import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowDocumentSchema, type WorkflowCompletionLedger } from '@ctr/core';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';

const document = WorkflowDocumentSchema.parse(
  JSON.parse(
    readFileSync(new URL('../../../docs/examples/workflow-fast-v1.json', import.meta.url), 'utf8'),
  ),
);
const digest = 'a'.repeat(64);
const event = { type: 'pull_request' as const, admitted: true as const };
const ledger = (records: WorkflowCompletionLedger['records'] = []): WorkflowCompletionLedger => ({
  key: document.key,
  version: document.version,
  contentDigest: digest,
  records,
});
const input = (records: WorkflowCompletionLedger['records'] = []) => ({
  document,
  contentDigest: digest,
  ledger: ledger(records),
  event,
  outputs: {},
});

describe('offline workflow node dispatch', () => {
  it('runs the Fast trigger and router with the exact preset and leaves unsupported work pending', async () => {
    const start = await dispatchWorkflowNode({ ...input(), nodeId: 'start' });
    expect(start).toMatchObject({
      kind: 'executed',
      record: { nodeId: 'start', status: 'succeeded' },
    });
    if (start.kind !== 'executed' || start.outcome !== 'succeeded')
      throw new Error('missing start');
    const route = vi.fn().mockResolvedValue({ target: 'small' });
    const routed = await dispatchWorkflowNode({
      ...input([start.record]),
      nodeId: 'route',
      outputs: { start: start.output },
      router: route,
    });
    expect(route).toHaveBeenCalledWith({
      preset: 'fixture-fast',
      dependencies: { start: start.output },
    });
    expect(routed).toMatchObject({
      kind: 'executed',
      record: { nodeId: 'route', status: 'succeeded' },
      output: { target: 'small' },
    });
    const pending = await dispatchWorkflowNode({
      ...input([start.record, { nodeId: 'route', status: 'succeeded' }]),
      nodeId: 'targeted-review',
      outputs: { route: { target: 'small' } },
    });
    expect(pending).toEqual({
      kind: 'unavailable',
      nodeId: 'targeted-review',
      nodeType: 'specialist_agent',
    });
  });
  it('refuses bad pins, premature dispatch, invalid events and duplicate execution without side effects', async () => {
    const router = vi.fn();
    await expect(
      dispatchWorkflowNode({
        ...input(),
        ledger: { ...ledger(), version: 2 },
        nodeId: 'route',
        router,
      }),
    ).rejects.toThrow();
    await expect(dispatchWorkflowNode({ ...input(), nodeId: 'route', router })).rejects.toThrow();
    await expect(
      dispatchWorkflowNode({
        ...input(),
        nodeId: 'start',
        event: { type: 'other', admitted: true } as never,
        router,
      }),
    ).rejects.toThrow();
    await expect(
      dispatchWorkflowNode({
        ...input(),
        nodeId: 'start',
        event: { type: 'pull_request', admitted: false } as never,
        router,
      }),
    ).rejects.toThrow();
    expect(
      await dispatchWorkflowNode({
        ...input([
          { nodeId: 'start', status: 'succeeded' },
          { nodeId: 'route', status: 'succeeded' },
        ]),
        nodeId: 'route',
        router,
      }),
    ).toEqual({ kind: 'already_completed', nodeId: 'route' });
    expect(router).not.toHaveBeenCalled();
  });
  it('leaves a ready router pending when no router is supplied and rejects a wrong digest', async () => {
    const records: WorkflowCompletionLedger['records'] = [{ nodeId: 'start', status: 'succeeded' }];
    expect(
      await dispatchWorkflowNode({ ...input(records), nodeId: 'route', outputs: { start: event } }),
    ).toEqual({ kind: 'unavailable', nodeId: 'route', nodeType: 'routing' });
    const router = vi.fn();
    await expect(
      dispatchWorkflowNode({
        ...input(records),
        contentDigest: 'b'.repeat(64),
        nodeId: 'route',
        outputs: { start: event },
        router,
      }),
    ).rejects.toThrow();
    expect(router).not.toHaveBeenCalled();
  });
  it('records router failure without leaking errors and prevents descendants', async () => {
    const records: WorkflowCompletionLedger['records'] = [{ nodeId: 'start', status: 'succeeded' }];
    const result = await dispatchWorkflowNode({
      ...input(records),
      nodeId: 'route',
      outputs: { start: event },
      router: () => {
        throw new Error('private');
      },
    });
    expect(result).toEqual({
      kind: 'executed',
      record: { nodeId: 'route', status: 'failed' },
      outcome: 'handler_failed',
    });
    await expect(
      dispatchWorkflowNode({
        ...input([...records, { nodeId: 'route', status: 'failed' }]),
        nodeId: 'targeted-review',
      }),
    ).rejects.toThrow();
  });
  it('passes only declared dependency outputs to typed handlers and refuses missing outputs', async () => {
    const records: WorkflowCompletionLedger['records'] = [
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'route', status: 'succeeded' },
    ];
    const handler = vi.fn().mockResolvedValue('review');
    await expect(
      dispatchWorkflowNode({
        ...input(records),
        nodeId: 'targeted-review',
        handlers: { specialist_agent: handler },
      }),
    ).rejects.toThrow();
    const result = await dispatchWorkflowNode({
      ...input(records),
      nodeId: 'targeted-review',
      outputs: { start: 'secret', route: 'route-output' },
      handlers: { specialist_agent: handler },
    });
    expect(result).toMatchObject({ record: { status: 'succeeded' }, output: 'review' });
    expect(handler).toHaveBeenCalledWith({
      node: document.nodes[2],
      dependencies: { route: 'route-output' },
    });
  });
});
