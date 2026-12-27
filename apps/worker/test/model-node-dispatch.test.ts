import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowDocumentSchema, type WorkflowCompletionLedger } from '@ctr/core';
import type { SyntheticTurnExecutor } from '@ctr/review';
import { createModelNodeDispatcher } from '../src/model-node-dispatch.js';

const binding = { tenantId: 'tenant', runId: 'run', headSha: 'a'.repeat(40) };
const model = { provider: 'provider', model: 'model', modelRevision: 'v1' };
const encodedContext = `ctr-shared-pr-context-v1\n${JSON.stringify({ formatVersion: 1, binding })}`;
const base = {
  formatVersion: 1,
  encodedContext,
  byteLength: Buffer.byteLength(encodedContext),
  contextHash: createHash('sha256').update(encodedContext).digest('hex'),
};
const turnConfig = {
  ...model,
  context: 'fresh',
  timeoutMs: 1000,
  maxOutputTokens: 20,
  maxCostMicrousd: 50,
};
const document = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'synthetic',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    {
      id: 'trim',
      type: 'context_transform',
      dependsOn: ['start'],
      config: { transform: 'truncate', maxCharacters: 4 },
    },
    { id: 'fresh', type: 'model_turn', dependsOn: ['trim'], config: turnConfig },
    { id: 'sibling', type: 'model_turn', dependsOn: ['trim'], config: turnConfig },
    {
      id: 'continued',
      type: 'model_turn',
      dependsOn: ['fresh'],
      config: { ...turnConfig, context: 'continued' },
    },
    { id: 'finish', type: 'finish', dependsOn: ['continued', 'sibling'], config: {} },
  ],
});
const digest = 'a'.repeat(64);
const records = (): WorkflowCompletionLedger['records'] => [];
const event = { type: 'pull_request' as const, admitted: true as const };
const executor = vi.fn(
  async (request: { binding: typeof binding; nodeId: string; model: typeof model }) => ({
    binding: request.binding,
    nodeId: request.nodeId,
    model: request.model,
    output: `answer-${request.nodeId}`,
    outputTokens: 1,
    costMicrousd: 1,
  }),
);
function setup(execute: SyntheticTurnExecutor = executor) {
  return createModelNodeDispatcher({
    binding,
    base,
    budgetBytes: 10000,
    deadline: Date.now() + 5000,
    execute,
    maxStoreBytes: 100000,
    initial: [{ binding, nodeId: 'start', content: 'source text' }],
  });
}
function input(nodeId: string, entries: WorkflowCompletionLedger['records']) {
  return {
    document,
    contentDigest: digest,
    ledger: {
      key: document.key,
      version: document.version,
      contentDigest: digest,
      records: entries,
    },
    nodeId,
    event,
    outputs: Object.fromEntries(
      entries.filter((x) => x.status === 'succeeded').map((x) => [x.nodeId, {}]),
    ),
    copyOutput: structuredClone,
  };
}

describe('model node dispatch', () => {
  it('runs a transform and independent fresh and continued turns with metadata separate from context', async () => {
    executor.mockClear();
    const dispatcher = setup();
    const entries = records();
    entries.push({ nodeId: 'start', status: 'succeeded' });
    for (const id of ['trim', 'fresh', 'sibling', 'continued']) {
      const result = await dispatcher.dispatch(input(id, entries));
      expect(result).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
      if (result.kind !== 'executed' || result.outcome !== 'succeeded') throw Error('failed');
      expect(JSON.stringify(result.output)).not.toContain('answer-');
      expect(JSON.stringify(result.output)).not.toContain('sour');
      entries.push(result.record);
    }
    const calls = executor.mock.calls as unknown as [{ context: { encodedContext: string } }][];
    expect(calls[0]![0].context.encodedContext).not.toContain('answer-');
    expect(calls[1]![0].context.encodedContext).not.toContain('answer-fresh');
    expect(calls[2]![0].context.encodedContext).toContain('answer-fresh');
    expect(calls[2]![0].context.encodedContext).not.toContain('answer-sibling');
    expect(dispatcher.read('trim')).toMatchObject({ content: 'sour' });
  });
  it('fails closed for missing resumed material and prevents descendants', async () => {
    executor.mockClear();
    const dispatcher = setup();
    const entries = [
      { nodeId: 'start', status: 'succeeded' as const },
      { nodeId: 'trim', status: 'succeeded' as const },
      { nodeId: 'fresh', status: 'succeeded' as const },
    ];
    const result = await dispatcher.dispatch(input('continued', entries));
    expect(result).toMatchObject({
      kind: 'executed',
      outcome: 'handler_failed',
      record: { nodeId: 'continued', status: 'failed' },
    });
    if (result.kind !== 'executed') throw Error('missing record');
    await expect(
      dispatcher.dispatch(input('finish', [...entries, result.record])),
    ).rejects.toThrow();
    expect(executor).not.toHaveBeenCalled();
    expect(dispatcher.read('continued')).toBeUndefined();
  });
  it('records cancellation and wrong-head responses as failures without storing outputs', async () => {
    for (const mode of ['cancel', 'head'] as const) {
      const controller = new AbortController();
      if (mode === 'cancel') controller.abort();
      const execute = vi.fn(
        async (request: { binding: typeof binding; nodeId: string; model: typeof model }) => ({
          binding: { ...request.binding, headSha: 'b'.repeat(40) },
          nodeId: request.nodeId,
          model: request.model,
          output: 'secret',
          outputTokens: 1,
          costMicrousd: 1,
        }),
      );
      const dispatcher = createModelNodeDispatcher({
        binding,
        base,
        budgetBytes: 10000,
        deadline: Date.now() + 5000,
        execute,
        maxStoreBytes: 100000,
        signal: controller.signal,
      });
      const entries = [
        { nodeId: 'start', status: 'succeeded' as const },
        { nodeId: 'trim', status: 'succeeded' as const },
      ];
      const result = await dispatcher.dispatch(input('fresh', entries));
      expect(result).toMatchObject({ outcome: 'handler_failed', record: { status: 'failed' } });
      expect(dispatcher.read('fresh')).toBeUndefined();
      if (mode === 'cancel') expect(execute).not.toHaveBeenCalled();
    }
  });
  it('checks graph readiness and prevents concurrent duplicate dispatch', async () => {
    let finish!: (value: unknown) => void;
    const execute = vi.fn(
      () =>
        new Promise<unknown>((resolve) => {
          finish = resolve;
        }),
    );
    const dispatcher = setup(execute);
    await expect(dispatcher.dispatch(input('fresh', []))).rejects.toThrow();
    expect(execute).not.toHaveBeenCalled();
    const entries = [
      { nodeId: 'start', status: 'succeeded' as const },
      { nodeId: 'trim', status: 'succeeded' as const },
    ];
    const pending = dispatcher.dispatch(input('fresh', entries));
    await expect(dispatcher.dispatch(input('fresh', entries))).rejects.toThrow();
    await Promise.resolve();
    finish({ binding, nodeId: 'fresh', model, output: 'ok', outputTokens: 1, costMicrousd: 1 });
    expect(await pending).toMatchObject({ outcome: 'succeeded' });
    expect(execute).toHaveBeenCalledTimes(1);
  });
  it('rejects foreign restored material and records transform and storage failures', async () => {
    expect(() =>
      createModelNodeDispatcher({
        binding,
        base,
        budgetBytes: 10000,
        deadline: Date.now() + 5000,
        execute: executor,
        maxStoreBytes: 100000,
        initial: [{ binding: { ...binding, runId: 'other' }, nodeId: 'start', content: 'secret' }],
      }),
    ).toThrow();
    const small = createModelNodeDispatcher({
      binding,
      base,
      budgetBytes: 10000,
      deadline: Date.now() + 5000,
      execute: executor,
      maxStoreBytes: 1,
    });
    const entries = [
      { nodeId: 'start', status: 'succeeded' as const },
      { nodeId: 'trim', status: 'succeeded' as const },
    ];
    const result = await small.dispatch(input('fresh', entries));
    expect(result).toMatchObject({
      outcome: 'handler_failed',
      record: { nodeId: 'fresh', status: 'failed' },
    });
    expect(small.read('fresh')).toBeUndefined();
    const noSource = createModelNodeDispatcher({
      binding,
      base,
      budgetBytes: 10000,
      deadline: Date.now() + 5000,
      execute: executor,
      maxStoreBytes: 100000,
    });
    expect(await noSource.dispatch(input('trim', entries.slice(0, 1)))).toMatchObject({
      outcome: 'handler_failed',
      record: { nodeId: 'trim', status: 'failed' },
    });
    expect(noSource.read('trim')).toBeUndefined();
  });
});
