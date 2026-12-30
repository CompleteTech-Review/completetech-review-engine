import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowDocumentSchema, type WorkflowCompletionLedger } from '@ctr/core';
import type { SyntheticTurnExecutor } from '@ctr/review';
import { createModelNodeDispatcher } from '../src/model-node-dispatch.js';

const binding = { tenantId: 'tenant-test', runId: 'run-test', headSha: 'a'.repeat(40) };
const model = { provider: 'provider', model: 'model', modelRevision: 'v1' };
const encodedContext = `ctr-shared-pr-context-v1\n${JSON.stringify({ formatVersion: 1, binding })}`;
const base = {
  formatVersion: 1,
  encodedContext,
  byteLength: Buffer.byteLength(encodedContext),
  contextHash: createHash('sha256').update(encodedContext).digest('hex'),
};
const config = {
  ...model,
  context: 'fresh',
  timeoutMs: 1000,
  maxOutputTokens: 20,
  maxCostMicrousd: 50,
};
const document = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'synthetic-observed',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    {
      id: 'redact',
      type: 'context_transform',
      dependsOn: ['start'],
      config: { transform: 'redact', maxCharacters: 100 },
    },
    { id: 'fresh', type: 'model_turn', dependsOn: ['redact'], config },
    {
      id: 'continued',
      type: 'model_turn',
      dependsOn: ['fresh'],
      config: { ...config, context: 'continued' },
    },
    { id: 'finish', type: 'finish', dependsOn: ['continued'], config: {} },
  ],
});
const digest = 'b'.repeat(64);
const event = { type: 'pull_request' as const, admitted: true as const };
const clock = (...times: number[]) => {
  let index = 0;
  return () => {
    const value = times[index++];
    if (value === undefined) throw new Error('clock exhausted');
    return value;
  };
};
function make(
  execute: SyntheticTurnExecutor,
  maxStoreBytes = 100_000,
  deadline = Date.now() + 5000,
) {
  return createModelNodeDispatcher({
    binding,
    base,
    budgetBytes: 10_000,
    deadline,
    execute,
    maxStoreBytes,
    initial: [{ binding, nodeId: 'start', content: 'private prompt material' }],
    redact: (content) => content.replace('private', '[redacted]'),
  });
}
function input(nodeId: string, records: WorkflowCompletionLedger['records']) {
  return {
    document,
    contentDigest: digest,
    ledger: { key: document.key, version: document.version, contentDigest: digest, records },
    nodeId,
    event,
    outputs: Object.fromEntries(records.map((entry) => [entry.nodeId, {}])),
    copyOutput: structuredClone,
  };
}

describe('observed run-bound model dispatch', () => {
  it('observes redaction, fresh and continued turns without returning stored material', async () => {
    const execute = vi.fn(
      async (request: { binding: typeof binding; nodeId: string; model: typeof model }) => ({
        binding: request.binding,
        nodeId: request.nodeId,
        model: request.model,
        output: `private answer for ${request.nodeId}`,
        outputTokens: 2,
        costMicrousd: 3,
      }),
    );
    const dispatcher = make(execute);
    const records: WorkflowCompletionLedger['records'] = [{ nodeId: 'start', status: 'succeeded' }];
    const transformed = await dispatcher.dispatchObserved(input('redact', records), clock(1, 2));
    expect(transformed.observation).toMatchObject({
      node: { id: 'redact', type: 'context_transform' },
      status: 'succeeded',
    });
    expect(dispatcher.read('redact')?.content).toBe('[redacted] prompt material');
    records.push(
      transformed.result.kind === 'executed'
        ? transformed.result.record
        : { nodeId: 'redact', status: 'failed' },
    );

    const fresh = await dispatcher.dispatchObserved(input('fresh', records), clock(3, 4));
    expect(fresh.observation).toMatchObject({
      run: { tenantId: binding.tenantId, runId: binding.runId },
      node: { id: 'fresh', type: 'model_turn' },
      status: 'succeeded',
    });
    expect(JSON.stringify(fresh.observation)).not.toMatch(/private|answer|prompt|transcript/);
    expect(JSON.stringify(fresh.result)).not.toMatch(/private|answer|prompt|transcript/);
    if (fresh.result.kind !== 'executed') throw new Error('fresh turn did not execute');
    records.push(fresh.result.record);

    const continued = await dispatcher.dispatchObserved(input('continued', records), clock(5, 6));
    expect(continued.observation).toMatchObject({
      node: { id: 'continued', type: 'model_turn' },
      status: 'succeeded',
    });
    expect(execute).toHaveBeenCalledTimes(2);
    expect(dispatcher.read('continued')?.transcript).toHaveLength(2);
  });

  it('reports timeout and failed storage as terminal failures and releases claims', async () => {
    const execute = vi.fn(async () => ({}) as never);
    const timeoutDispatcher = make(execute, 100_000, Date.now() - 1);
    const entries = [
      { nodeId: 'start', status: 'succeeded' as const },
      { nodeId: 'redact', status: 'succeeded' as const },
    ];
    const timeout = await timeoutDispatcher.dispatchObserved(
      input('fresh', entries),
      clock(10, 11),
    );
    expect(timeout.observation).toMatchObject({ node: { id: 'fresh' }, status: 'failed' });
    expect(timeout.result).toMatchObject({
      outcome: 'handler_failed',
      record: { status: 'failed' },
    });
    expect(execute).not.toHaveBeenCalled();

    const storageDispatcher = make(
      vi.fn(async (request: { binding: typeof binding; nodeId: string; model: typeof model }) => ({
        binding: request.binding,
        nodeId: request.nodeId,
        model: request.model,
        output: 'stored output',
        outputTokens: 1,
        costMicrousd: 1,
      })),
      250,
    );
    const failed = await storageDispatcher.dispatchObserved(input('fresh', entries), clock(12, 13));
    expect(failed.observation).toMatchObject({ status: 'failed' });
    expect(storageDispatcher.read('fresh')).toBeUndefined();

    const invalidClockDispatcher = make(
      vi.fn(async () => {
        throw new Error('should not run');
      }),
    );
    await expect(
      invalidClockDispatcher.dispatchObserved(input('fresh', entries), clock(Number.NaN)),
    ).rejects.toThrow('finite number');
    expect(await invalidClockDispatcher.dispatch(input('fresh', entries))).toMatchObject({
      outcome: 'handler_failed',
    });
  });

  it('shares terminal claims across observed and ordinary dispatch and leaves completed replay unobserved', async () => {
    const execute = vi.fn(
      async (request: { binding: typeof binding; nodeId: string; model: typeof model }) => ({
        binding: request.binding,
        nodeId: request.nodeId,
        model: request.model,
        output: 'synthetic',
        outputTokens: 1,
        costMicrousd: 1,
      }),
    );
    const dispatcher = make(execute);
    const entries = [
      { nodeId: 'start', status: 'succeeded' as const },
      { nodeId: 'redact', status: 'succeeded' as const },
    ];
    const observed = await dispatcher.dispatchObserved(input('fresh', entries), clock(20, 21));
    expect(observed.observation?.node.id).toBe('fresh');
    await expect(dispatcher.dispatch(input('fresh', entries))).rejects.toThrow('node_claimed');
    const replayDispatcher = make(execute);
    const replay = await replayDispatcher.dispatchObserved(
      input('fresh', [...entries, { nodeId: 'fresh', status: 'succeeded' }]),
      clock(22),
    );
    expect(replay).toEqual({ result: { kind: 'already_completed', nodeId: 'fresh' } });
    expect(execute).toHaveBeenCalledTimes(1);
  });
});
