import { readFileSync } from 'node:fs';
import { deserialize, serialize } from 'node:v8';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowDocumentSchema, type WorkflowCompletionLedger } from '@ctr/core';
import { dispatchWorkflowNodeWithObservation } from '../src/workflow-stage-observations.js';
import type { WorkflowNodeDispatchInput } from '../src/workflow-node-dispatch.js';

const baseDocument = WorkflowDocumentSchema.parse(
  JSON.parse(
    readFileSync(new URL('../../../docs/examples/workflow-fast-v1.json', import.meta.url), 'utf8'),
  ),
);
const digest = 'a'.repeat(64);
const run = { tenantId: 'tenant-test', runId: 'run-test' };
const event = { type: 'pull_request' as const, admitted: true as const };
const copyOutput = (value: unknown): unknown => deserialize(serialize(value));
const ledger = (records: WorkflowCompletionLedger['records'] = []): WorkflowCompletionLedger => ({
  key: baseDocument.key,
  version: baseDocument.version,
  contentDigest: digest,
  records,
});
const input = (
  nodeId: string,
  records: WorkflowCompletionLedger['records'] = [],
): WorkflowNodeDispatchInput => ({
  document: baseDocument,
  contentDigest: digest,
  ledger: ledger(records),
  nodeId,
  event,
  outputs: {},
  copyOutput,
});
const tickClock = (...times: number[]) => {
  let index = 0;
  return () => {
    const value = times[index];
    index += 1;
    if (value === undefined) throw new Error('clock exhausted');
    return value;
  };
};

describe('offline workflow stage observations', () => {
  it('observes trigger and routing execution with deterministic bounded fields', async () => {
    const trigger = await dispatchWorkflowNodeWithObservation(
      input('start'),
      run,
      tickClock(10, 11),
    );
    expect(trigger.result).toMatchObject({
      kind: 'executed',
      record: { nodeId: 'start', status: 'succeeded' },
    });
    expect(trigger.observation).toEqual({
      run,
      workflow: { key: baseDocument.key, version: baseDocument.version, contentDigest: digest },
      node: { id: 'start', type: 'trigger' },
      startedAt: 10,
      finishedAt: 11,
      status: 'succeeded',
    });

    const route = await dispatchWorkflowNodeWithObservation(
      {
        ...input('route', [{ nodeId: 'start', status: 'succeeded' }]),
        outputs: { start: event },
        router: () => 'small',
      },
      run,
      tickClock(12, 14),
    );
    expect(route.result).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
    expect(route.observation).toMatchObject({
      node: { id: 'route', type: 'routing' },
      startedAt: 12,
      finishedAt: 14,
    });
  });

  it.each(['return', 'throw'] as const)(
    'captures the validated node identity when a specialist handler mutates it and then %ss',
    async (action) => {
      const records: WorkflowCompletionLedger['records'] = [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: 'route', status: 'succeeded' },
      ];
      const handler = vi.fn(({ node }: { node: { id: string } }) => {
        node.id = 'mutated';
        if (action === 'throw') throw new Error('private handler detail');
        return 'review';
      });
      const observed = await dispatchWorkflowNodeWithObservation(
        {
          ...input('targeted-review', records),
          outputs: { route: 'route-result' },
          handlers: { specialist_agent: handler },
        },
        run,
        tickClock(20, 25),
      );
      expect(observed.result).toMatchObject({
        kind: 'executed',
        outcome: action === 'throw' ? 'handler_failed' : 'succeeded',
        record: { nodeId: 'targeted-review', status: action === 'throw' ? 'failed' : 'succeeded' },
      });
      expect(observed.observation).toMatchObject({
        node: { id: 'targeted-review', type: 'specialist_agent' },
        startedAt: 20,
        finishedAt: 25,
        status: action === 'throw' ? 'failed' : 'succeeded',
      });
      expect(JSON.stringify(observed)).not.toContain('private handler detail');
    },
  );

  it.each(['shared_scanner', 'context_transform', 'model_turn'] as const)(
    'observes the %s callback as a bounded successful stage',
    async (nodeType) => {
      const source = WorkflowDocumentSchema.parse(
        JSON.parse(
          readFileSync(
            new URL('../../../docs/examples/workflow-document-v1.json', import.meta.url),
            'utf8',
          ),
        ),
      );
      const target = source.nodes.find((node) => node.type === nodeType);
      const triggerNode = source.nodes.find((node) => node.type === 'trigger');
      const finishNode = source.nodes.find((node) => node.type === 'finish');
      if (!target || !triggerNode || !finishNode) throw new Error('missing workflow fixture node');
      const graph = WorkflowDocumentSchema.parse({
        ...source,
        nodes: [
          triggerNode,
          { ...target, dependsOn: [triggerNode.id] },
          { ...finishNode, dependsOn: [target.id] },
        ],
      });
      const graphInput: WorkflowNodeDispatchInput = {
        document: graph,
        contentDigest: digest,
        ledger: {
          key: graph.key,
          version: graph.version,
          contentDigest: digest,
          records: [{ nodeId: triggerNode.id, status: 'succeeded' }],
        },
        nodeId: target.id,
        event,
        outputs: { [triggerNode.id]: event },
        copyOutput,
        handlers: {
          shared_scanner: () => ({ scanner: 'ran' }),
          context_transform: () => ({ transform: 'ran' }),
          model_turn: () => ({ model: 'ran' }),
        },
      };
      const observed = await dispatchWorkflowNodeWithObservation(
        graphInput,
        run,
        tickClock(30, 34),
      );
      expect(observed.result).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
      expect(observed.observation).toMatchObject({
        workflow: { key: graph.key, version: graph.version, contentDigest: digest },
        node: { id: target.id, type: nodeType },
        startedAt: 30,
        finishedAt: 34,
        status: 'succeeded',
      });
    },
  );

  it('does not observe replayed, unavailable, or rejected dispatches', async () => {
    const replayed = await dispatchWorkflowNodeWithObservation(
      input('start', [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: 'route', status: 'succeeded' },
      ]),
      run,
      tickClock(1),
    );
    expect(replayed).toEqual({ result: { kind: 'already_completed', nodeId: 'start' } });

    const unavailable = await dispatchWorkflowNodeWithObservation(
      { ...input('route', [{ nodeId: 'start', status: 'succeeded' }]), outputs: { start: event } },
      run,
      tickClock(2),
    );
    expect(unavailable).toEqual({
      result: { kind: 'unavailable', nodeId: 'route', nodeType: 'routing' },
    });

    const handler = vi.fn();
    await expect(
      dispatchWorkflowNodeWithObservation(input('route'), run, tickClock(3, 4)),
    ).rejects.toThrow();
    expect(handler).not.toHaveBeenCalled();
  });

  it('rejects invalid or backwards clocks before returning evidence', async () => {
    const handler = vi.fn().mockResolvedValue('small');
    const request = {
      ...input('route', [{ nodeId: 'start', status: 'succeeded' }]),
      outputs: { start: event },
      router: handler,
    };
    await expect(
      dispatchWorkflowNodeWithObservation(request, run, tickClock(Number.NaN)),
    ).rejects.toThrow('finite number');
    expect(handler).not.toHaveBeenCalled();
    await expect(
      dispatchWorkflowNodeWithObservation(request, run, tickClock(8, 7)),
    ).rejects.toThrow('moved backwards');
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
