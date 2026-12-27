import { readFileSync } from 'node:fs';
import { deserialize, serialize } from 'node:v8';
import { describe, expect, it, vi } from 'vitest';
import {
  replayWorkflowGraph,
  WorkflowDocumentSchema,
  type WorkflowCompletionLedger,
} from '@ctr/core';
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
// For these fixtures V8 copies typed array bytes and rejects raw SharedArrayBuffers.
const copyFixtureOutput = (value: unknown): unknown => deserialize(serialize(value));
const input = (records: WorkflowCompletionLedger['records'] = []) => ({
  document,
  contentDigest: digest,
  ledger: ledger(records),
  event,
  outputs: {},
  copyOutput: copyFixtureOutput,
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
  it('isolates saved outputs from a failing handler and a ready sibling', async () => {
    const specialist = document.nodes.find((node) => node.type === 'specialist_agent');
    if (!specialist) throw new Error('missing specialist');
    const graph = WorkflowDocumentSchema.parse({
      ...document,
      nodes: [
        ...document.nodes.filter((node) => node.type !== 'finish'),
        { ...specialist, id: 'sibling' },
        { id: 'finish', type: 'finish', dependsOn: [specialist.id, 'sibling'], config: {} },
      ],
    });
    const records: WorkflowCompletionLedger['records'] = [
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'route', status: 'succeeded' },
    ];
    const bytes = new Uint8Array(new SharedArrayBuffer(1));
    const outputs = { route: [{ target: 'first', bytes }, { target: 'second' }] };
    let writtenByte: number | undefined;
    const failed = await dispatchWorkflowNode({
      ...input(records),
      document: graph,
      nodeId: specialist.id,
      outputs,
      handlers: {
        specialist_agent: ({ dependencies }) => {
          if (!Array.isArray(dependencies.route)) throw new Error('expected array');
          dependencies.route[0].target = 'changed';
          dependencies.route[0].bytes[0] = 42;
          writtenByte = dependencies.route.shift().bytes[0];
          throw new Error('failure');
        },
      },
    });
    expect(writtenByte).toBe(42);
    expect(failed).toMatchObject({ outcome: 'handler_failed' });
    if (failed.kind !== 'executed') throw new Error('handler was not executed');
    const sibling = vi.fn();
    await dispatchWorkflowNode({
      ...input([...records, failed.record]),
      document: graph,
      nodeId: 'sibling',
      outputs,
      handlers: { specialist_agent: sibling },
    });
    expect(bytes[0]).toBe(0);
    expect(outputs.route).toEqual([{ target: 'first', bytes }, { target: 'second' }]);
    expect(sibling.mock.calls[0]?.[0].dependencies.route[0].bytes[0]).toBe(0);
    expect(sibling.mock.calls[0]?.[0].dependencies.route).toEqual(outputs.route);
  });
  it.each([
    ['route', 'routing', 'start'],
    ['targeted-review', 'specialist_agent', 'route'],
  ] as const)(
    'skips dependency outputs when %s is unavailable',
    async (nodeId, nodeType, dependency) => {
      const records: WorkflowCompletionLedger['records'] = [
        { nodeId: 'start', status: 'succeeded' },
      ];
      if (dependency === 'route') records.push({ nodeId: 'route', status: 'succeeded' });
      const copyOutput = vi.fn(copyFixtureOutput);
      const request = { ...input(records), nodeId, copyOutput };
      const unavailable = { kind: 'unavailable', nodeId, nodeType };
      await expect(
        dispatchWorkflowNode({ ...request, outputs: { [dependency]: () => undefined } }),
      ).resolves.toEqual(unavailable);
      expect(copyOutput).not.toHaveBeenCalled();
      await expect(dispatchWorkflowNode(request)).resolves.toEqual(unavailable);
    },
  );
  it.each([
    { reason: 'a function', start: () => undefined },
    { reason: 'a nested shared buffer', start: { buffer: new SharedArrayBuffer(1) } },
  ])('rejects $reason before invoking the router', async ({ start }) => {
    const router = vi.fn();
    await expect(
      dispatchWorkflowNode({
        ...input([{ nodeId: 'start', status: 'succeeded' }]),
        nodeId: 'route',
        outputs: { start },
        router,
      }),
    ).rejects.toThrow();
    expect(router).not.toHaveBeenCalled();
  });
  it.each(['return', 'throw'] as const)(
    'records the dispatched node when its handler changes its id and then %ss',
    async (action) => {
      const specialist = document.nodes.find((node) => node.type === 'specialist_agent');
      if (!specialist) throw new Error('missing specialist');
      const graph = WorkflowDocumentSchema.parse({
        ...document,
        nodes: [
          ...document.nodes.filter((node) => node.type !== 'finish'),
          { ...specialist, id: 'sibling' },
          { id: 'finish', type: 'finish', dependsOn: [specialist.id, 'sibling'], config: {} },
        ],
      });
      const records: WorkflowCompletionLedger['records'] = [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: 'route', status: 'succeeded' },
      ];
      const result = await dispatchWorkflowNode({
        ...input(records),
        document: graph,
        nodeId: specialist.id,
        outputs: { route: 'route-output' },
        handlers: {
          specialist_agent: ({ node }) => {
            node.id = 'sibling';
            if (action === 'throw') throw new Error('handler failed');
            return 'review';
          },
        },
      });
      expect(result.kind).toBe('executed');
      if (result.kind !== 'executed') throw new Error('handler was not executed');
      expect(result.record).toEqual({
        nodeId: specialist.id,
        status: action === 'throw' ? 'failed' : 'succeeded',
      });
      const replay = replayWorkflowGraph(graph, digest, ledger([...records, result.record]));
      expect(replay.ready).toContain('sibling');
      expect(replay.ready).not.toContain(specialist.id);
    },
  );
});
