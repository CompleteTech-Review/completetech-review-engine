import { deserialize, serialize } from 'node:v8';
import { describe, expect, it, vi } from 'vitest';
import {
  WorkflowDocumentSchema,
  type WorkflowCompletionLedger,
  type WorkflowDocument,
} from '@ctr/core';
import { dispatchWorkflowNodeWithObservation } from '../src/workflow-stage-observations.js';
import type { WorkflowNodeDispatchInput } from '../src/workflow-node-dispatch.js';

const baseDigest = 'a'.repeat(64);
const alternateDigest = 'b'.repeat(64);
const event = { type: 'pull_request' as const, admitted: true as const };
const copyOutput = (value: unknown): unknown => deserialize(serialize(value));

const makeTwoSiblingDocument = (
  key = 'sibling-workflow',
  version = 1,
  alphaAgent = 'security',
  betaAgent = 'architecture',
): WorkflowDocument =>
  WorkflowDocumentSchema.parse({
    schemaVersion: 1,
    key,
    version,
    nodes: [
      { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
      {
        id: 'alpha',
        type: 'specialist_agent',
        dependsOn: ['start'],
        config: {
          agent: alphaAgent,
          manifestVersion: '1.0.0',
          timeoutMs: 30_000,
          maxCostMicrousd: 1_000,
        },
      },
      {
        id: 'beta',
        type: 'specialist_agent',
        dependsOn: ['start'],
        config: {
          agent: betaAgent,
          manifestVersion: '1.0.0',
          timeoutMs: 30_000,
          maxCostMicrousd: 1_000,
        },
      },
      { id: 'done', type: 'finish', dependsOn: ['alpha', 'beta'], config: {} },
    ],
  });

const makeLedger = (
  document: WorkflowDocument,
  contentDigest: string,
  records: WorkflowCompletionLedger['records'] = [{ nodeId: 'start', status: 'succeeded' }],
): WorkflowCompletionLedger => ({
  key: document.key,
  version: document.version,
  contentDigest,
  records,
});

const makeClock = (onStart: () => void, startedAt = 10, finishedAt = 11) => {
  let calls = 0;
  return () => {
    calls += 1;
    if (calls === 1) {
      onStart();
      return startedAt;
    }
    if (calls === 2) return finishedAt;
    throw new Error('clock exhausted');
  };
};

describe('dispatch clock identity pinning', () => {
  it('keeps the pinned sibling when the start clock switches nodeId to another ready sibling', async () => {
    const document = makeTwoSiblingDocument();
    const ledger = makeLedger(document, baseDigest);
    const run = { tenantId: 'tenant-1', runId: 'run-1' };
    const handler = vi.fn(() => ({ agentId: 'security', status: 'completed' }));
    const request: WorkflowNodeDispatchInput = {
      document,
      contentDigest: baseDigest,
      ledger,
      nodeId: 'alpha',
      event,
      outputs: { start: event },
      copyOutput,
      handlers: { specialist_agent: handler },
    };

    const observed = await dispatchWorkflowNodeWithObservation(
      request,
      run,
      makeClock(() => {
        request.nodeId = 'beta';
        run.tenantId = 'tenant-tampered';
        run.runId = 'run-tampered';
      }),
    );

    expect(observed.result).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      record: { nodeId: 'alpha', status: 'succeeded' },
    });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith({
      node: expect.objectContaining({
        id: 'alpha',
        type: 'specialist_agent',
        config: expect.objectContaining({ agent: 'security' }),
      }),
      dependencies: { start: event },
    });
    expect(observed.observation).toEqual({
      run: { tenantId: 'tenant-1', runId: 'run-1' },
      workflow: { key: document.key, version: document.version, contentDigest: baseDigest },
      node: { id: 'alpha', type: 'specialist_agent' },
      startedAt: 10,
      finishedAt: 11,
      status: 'succeeded',
    });
  });

  it('keeps the pinned document, digest, and ledger when the start clock swaps them together', async () => {
    const document = makeTwoSiblingDocument();
    const ledger = makeLedger(document, baseDigest);
    const alternateDocument = makeTwoSiblingDocument('alternate-workflow', 2, 'other-agent');
    const alternateLedger = makeLedger(alternateDocument, alternateDigest);
    const run = { tenantId: 'tenant-1', runId: 'run-2' };
    const handler = vi.fn(() => ({ agentId: 'security', status: 'completed' }));
    const request: WorkflowNodeDispatchInput = {
      document,
      contentDigest: baseDigest,
      ledger,
      nodeId: 'alpha',
      event,
      outputs: { start: event },
      copyOutput,
      handlers: { specialist_agent: handler },
    };

    const observed = await dispatchWorkflowNodeWithObservation(
      request,
      run,
      makeClock(() => {
        request.document = alternateDocument;
        request.contentDigest = alternateDigest;
        request.ledger = alternateLedger;
      }),
    );

    expect(observed.result).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      record: { nodeId: 'alpha', status: 'succeeded' },
    });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith({
      node: expect.objectContaining({
        id: 'alpha',
        type: 'specialist_agent',
        config: expect.objectContaining({ agent: 'security' }),
      }),
      dependencies: { start: event },
    });
    expect(observed.observation).toEqual({
      run: { tenantId: 'tenant-1', runId: 'run-2' },
      workflow: { key: document.key, version: document.version, contentDigest: baseDigest },
      node: { id: 'alpha', type: 'specialist_agent' },
      startedAt: 10,
      finishedAt: 11,
      status: 'succeeded',
    });
  });

  it('keeps the pinned nested node config when the start clock mutates it in place', async () => {
    const document = makeTwoSiblingDocument();
    const ledger = makeLedger(document, baseDigest);
    const run = { tenantId: 'tenant-1', runId: 'run-3' };
    const handler = vi.fn(() => ({ agentId: 'security', status: 'completed' }));
    const request: WorkflowNodeDispatchInput = {
      document,
      contentDigest: baseDigest,
      ledger,
      nodeId: 'alpha',
      event,
      outputs: { start: event },
      copyOutput,
      handlers: { specialist_agent: handler },
    };

    const observed = await dispatchWorkflowNodeWithObservation(
      request,
      run,
      makeClock(() => {
        const alpha = document.nodes.find((node) => node.id === 'alpha');
        if (alpha?.type === 'specialist_agent') {
          alpha.config.agent = 'tampered-agent';
          alpha.config.timeoutMs = 1;
          alpha.config.maxCostMicrousd = 1;
        }
      }),
    );

    expect(observed.result).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      record: { nodeId: 'alpha', status: 'succeeded' },
    });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith({
      node: expect.objectContaining({
        id: 'alpha',
        config: {
          agent: 'security',
          manifestVersion: '1.0.0',
          timeoutMs: 30_000,
          maxCostMicrousd: 1_000,
        },
      }),
      dependencies: { start: event },
    });
    expect(observed.observation).toEqual({
      run: { tenantId: 'tenant-1', runId: 'run-3' },
      workflow: { key: document.key, version: document.version, contentDigest: baseDigest },
      node: { id: 'alpha', type: 'specialist_agent' },
      startedAt: 10,
      finishedAt: 11,
      status: 'succeeded',
    });
  });

  it('keeps the pinned ledger when the start clock appends a completion record', async () => {
    const document = makeTwoSiblingDocument();
    const ledger = makeLedger(document, baseDigest);
    const run = { tenantId: 'tenant-1', runId: 'run-4' };
    const handler = vi.fn(() => ({ agentId: 'security', status: 'completed' }));
    const request: WorkflowNodeDispatchInput = {
      document,
      contentDigest: baseDigest,
      ledger,
      nodeId: 'alpha',
      event,
      outputs: { start: event },
      copyOutput,
      handlers: { specialist_agent: handler },
    };

    const observed = await dispatchWorkflowNodeWithObservation(
      request,
      run,
      makeClock(() => {
        ledger.records.push({ nodeId: 'alpha', status: 'succeeded' });
      }),
    );

    expect(observed.result).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      record: { nodeId: 'alpha', status: 'succeeded' },
    });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(observed.observation).toEqual({
      run: { tenantId: 'tenant-1', runId: 'run-4' },
      workflow: { key: document.key, version: document.version, contentDigest: baseDigest },
      node: { id: 'alpha', type: 'specialist_agent' },
      startedAt: 10,
      finishedAt: 11,
      status: 'succeeded',
    });
  });

  it('returns no observation for a replayed node even if the start clock removes the record', async () => {
    const document = makeTwoSiblingDocument();
    const ledger = makeLedger(document, baseDigest, [
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'alpha', status: 'succeeded' },
    ]);
    const handler = vi.fn();
    const request: WorkflowNodeDispatchInput = {
      document,
      contentDigest: baseDigest,
      ledger,
      nodeId: 'alpha',
      event,
      outputs: { start: event },
      copyOutput,
      handlers: { specialist_agent: handler },
    };

    const observed = await dispatchWorkflowNodeWithObservation(
      request,
      { tenantId: 'tenant-1', runId: 'run-replay' },
      makeClock(() => {
        ledger.records.pop();
      }),
    );

    expect(observed).toEqual({ result: { kind: 'already_completed', nodeId: 'alpha' } });
    expect(observed.observation).toBeUndefined();
    expect(handler).not.toHaveBeenCalled();
  });

  it('keeps dispatch refusals and output copying errors without emitting observations', async () => {
    const document = makeTwoSiblingDocument();
    const run = { tenantId: 'tenant-1', runId: 'run-refused' };
    const handler = vi.fn();

    await expect(
      dispatchWorkflowNodeWithObservation(
        {
          document,
          contentDigest: baseDigest,
          ledger: makeLedger(document, baseDigest),
          nodeId: 'alpha',
          event: { type: 'pull_request', admitted: false } as unknown as typeof event,
          outputs: { start: event },
          copyOutput,
          handlers: { specialist_agent: handler },
        },
        run,
        makeClock(() => {}),
      ),
    ).rejects.toThrow('Admitted pull request event required');

    await expect(
      dispatchWorkflowNodeWithObservation(
        {
          document,
          contentDigest: baseDigest,
          ledger: makeLedger(document, baseDigest),
          nodeId: 'alpha',
          event,
          outputs: {},
          copyOutput,
          handlers: { specialist_agent: handler },
        },
        run,
        makeClock(() => {}),
      ),
    ).rejects.toThrow('Missing dependency output');

    await expect(
      dispatchWorkflowNodeWithObservation(
        {
          document,
          contentDigest: baseDigest,
          ledger: makeLedger(document, baseDigest),
          nodeId: 'alpha',
          event,
          outputs: { start: event },
          copyOutput: () => {
            throw new Error('copy refused');
          },
          handlers: { specialist_agent: handler },
        },
        run,
        makeClock(() => {}),
      ),
    ).rejects.toThrow('copy refused');

    await expect(
      dispatchWorkflowNodeWithObservation(
        {
          document,
          contentDigest: alternateDigest,
          ledger: makeLedger(document, baseDigest),
          nodeId: 'alpha',
          event,
          outputs: { start: event },
          copyOutput,
          handlers: { specialist_agent: handler },
        },
        run,
        makeClock(() => {}),
      ),
    ).rejects.toThrow('Workflow pin does not match completion ledger');

    await expect(
      dispatchWorkflowNodeWithObservation(
        {
          document,
          contentDigest: baseDigest,
          ledger: makeLedger(document, baseDigest),
          nodeId: 'done',
          event,
          outputs: { start: event },
          copyOutput,
          handlers: { specialist_agent: handler },
        },
        run,
        makeClock(() => {}),
      ),
    ).rejects.toThrow('Workflow node is not ready');

    expect(handler).not.toHaveBeenCalled();
  });
});
