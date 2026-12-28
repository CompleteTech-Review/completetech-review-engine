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
function setup(
  execute: SyntheticTurnExecutor = executor,
  overrides: Partial<Parameters<typeof createModelNodeDispatcher>[0]> = {},
) {
  return createModelNodeDispatcher({
    binding,
    base,
    budgetBytes: 10000,
    deadline: Date.now() + 5000,
    execute,
    maxStoreBytes: 100000,
    initial: [{ binding, nodeId: 'start', content: 'source text' }],
    ...overrides,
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
  it('fails a turn cancelled after model validation and before storage', async () => {
    const controller = new AbortController();
    let abortedBeforeSave = false;
    const dispatcher = setup(
      async (request) => {
        // Let the executor wrapper and model step settle before the adapter resumes.
        function abortAfter(remaining: number) {
          if (remaining > 0) return queueMicrotask(() => abortAfter(remaining - 1));
          abortedBeforeSave = dispatcher.read('fresh') === undefined;
          controller.abort();
        }
        abortAfter(5);
        return {
          binding,
          nodeId: request.nodeId,
          model,
          output: 'valid',
          outputTokens: 1,
          costMicrousd: 1,
        };
      },
      { signal: controller.signal },
    );
    const entries = records();
    entries.push({ nodeId: 'start', status: 'succeeded' }, { nodeId: 'trim', status: 'succeeded' });
    const result = await dispatcher.dispatch(input('fresh', entries));
    expect(abortedBeforeSave).toBe(true);
    expect(result).toMatchObject({
      outcome: 'handler_failed',
      record: { nodeId: 'fresh', status: 'failed' },
    });
    expect(dispatcher.read('fresh')).toBeUndefined();
    if (result.kind !== 'executed') throw Error('missing record');
    await expect(
      dispatcher.dispatch(input('continued', [...entries, result.record])),
    ).rejects.toThrow('not ready');
  });

  it('charges exactly the declared fields of restored material at every level', () => {
    const extra = new ArrayBuffer(10000);
    const message = { role: 'assistant' as const, content: 'answer' };
    const item = { binding, nodeId: 'fresh', content: 'answer', model, transcript: [message] };
    const initial = [
      {
        ...item,
        extra,
        binding: { ...binding, extra },
        model: { ...model, extra },
        transcript: [{ ...message, extra }],
      },
    ];
    expect(setup(executor, { initial, maxStoreBytes: 512 }).read('fresh')).toStrictEqual(item);
    const bytes = Buffer.byteLength(JSON.stringify(item));
    expect(setup(executor, { initial, maxStoreBytes: bytes }).read('fresh')).toStrictEqual(item);
    expect(() => setup(executor, { initial, maxStoreBytes: bytes - 1 })).toThrow('store_limit');
  });

  it('copies only the original messages when a transcript grows during restore', () => {
    const message = { role: 'assistant' as const, content: 'answer' };
    const transcript = Array.from({ length: 1000 }, () => message);
    transcript[0] = {
      role: 'assistant',
      get content() {
        transcript.push(message);
        return message.content;
      },
    };
    const initial = [{ binding, nodeId: 'fresh', content: 'answer', model, transcript }];
    const dispatcher = setup(executor, { initial });

    expect(transcript).toHaveLength(1001);
    expect(dispatcher.read('fresh')?.transcript).toHaveLength(1000);
    expect(() => setup(executor, { initial })).toThrow('invalid_material');
  });

  it('rejects malformed restored model fields and sparse transcripts', () => {
    const item = { binding, nodeId: 'fresh', content: 'answer' };
    for (const invalid of [
      { model: { ...model, provider: new ArrayBuffer(10000) } },
      { transcript: Array(1) },
    ]) {
      const initial = [{ ...item, ...invalid }] as unknown as [typeof item];
      expect(() => setup(executor, { initial })).toThrow('invalid_material');
    }
  });

  class DispatchRequest {
    document = document;
    contentDigest = digest;
    event = event;
    ledger: WorkflowCompletionLedger;
    outputs: Record<string, unknown>;
    copies = 0;

    constructor(
      public nodeId: string,
      entries: WorkflowCompletionLedger['records'],
    ) {
      const request = input(nodeId, entries);
      this.ledger = request.ledger;
      this.outputs = request.outputs;
    }

    copyOutput(value: unknown) {
      this.copies++;
      return structuredClone(value);
    }

    router({ preset }: { preset: string }) {
      return preset;
    }
  }

  it('copies dependencies with the original request as the receiver', async () => {
    const request = new DispatchRequest('fresh', [
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'trim', status: 'succeeded' },
    ]);
    expect(await setup().dispatch(request)).toMatchObject({ outcome: 'succeeded' });
    expect(request.copies).toBe(1);
  });

  it('forwards a router inherited from the request prototype', async () => {
    const request = new DispatchRequest('route', [{ nodeId: 'start', status: 'succeeded' }]);
    request.document = WorkflowDocumentSchema.parse({
      ...document,
      nodes: [
        document.nodes[0],
        { id: 'route', type: 'routing', dependsOn: ['start'], config: { preset: 'fixture-fast' } },
        { id: 'finish', type: 'finish', dependsOn: ['route'], config: {} },
      ],
    });
    expect(await setup().dispatch(request)).toMatchObject({
      outcome: 'succeeded',
      output: 'fixture-fast',
    });
  });

  it('delegates ready nodes to inherited handlers', async () => {
    class Handlers {
      finish() {
        return 42;
      }
    }
    const entries = ['start', 'trim', 'fresh', 'sibling', 'continued'].map((nodeId) => ({
      nodeId,
      status: 'succeeded' as const,
    }));
    expect(
      await setup().dispatch({ ...input('finish', entries), handlers: new Handlers() }),
    ).toMatchObject({ outcome: 'succeeded', output: 42 });
  });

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
  it('calls a resumed fresh turn without exposing sibling material through this', async () => {
    let calledWithoutReceiver = false;
    const dispatcher = createModelNodeDispatcher({
      binding,
      base,
      budgetBytes: 10000,
      deadline: Date.now() + 5000,
      execute: function (this: unknown, request) {
        calledWithoutReceiver = this === undefined;
        return executor(request);
      },
      maxStoreBytes: 100000,
      initial: [
        {
          binding,
          nodeId: 'sibling',
          model,
          content: 'private',
          transcript: [{ role: 'assistant', content: 'private' }],
        },
      ],
    });
    const result = await dispatcher.dispatch(
      input('fresh', [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: 'trim', status: 'succeeded' },
        { nodeId: 'sibling', status: 'succeeded' },
      ]),
    );
    expect(result).toMatchObject({ outcome: 'succeeded' });
    expect(calledWithoutReceiver).toBe(true);
  });
  it('keeps claims on the original node when the caller reuses a pending request', async () => {
    const dispatcher = setup();
    const entries: WorkflowCompletionLedger['records'] = [
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'trim', status: 'succeeded' },
    ];
    const request = input('fresh', entries);
    const pending = dispatcher.dispatch(request);
    request.nodeId = 'sibling';
    const result = await pending;
    expect(result).toMatchObject({ outcome: 'succeeded', record: { nodeId: 'fresh' } });
    if (result.kind !== 'executed') throw Error('missing record');
    entries.push(result.record);
    expect(await dispatcher.dispatch(input(request.nodeId, entries))).toMatchObject({
      outcome: 'succeeded',
      record: { nodeId: 'sibling' },
    });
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
  it('enforces the original store limit after the caller changes options', async () => {
    const options = {
      binding,
      base,
      budgetBytes: 10000,
      deadline: Date.now() + 5000,
      execute: executor,
      maxStoreBytes: 1,
    };
    const small = createModelNodeDispatcher(options);
    options.maxStoreBytes = Infinity;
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
  });
  it('rejects foreign restored material and records transform failures', async () => {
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
    const noSource = createModelNodeDispatcher({
      binding,
      base,
      budgetBytes: 10000,
      deadline: Date.now() + 5000,
      execute: executor,
      maxStoreBytes: 100000,
    });
    expect(
      await noSource.dispatch(input('trim', [{ nodeId: 'start', status: 'succeeded' }])),
    ).toMatchObject({
      outcome: 'handler_failed',
      record: { nodeId: 'trim', status: 'failed' },
    });
    expect(noSource.read('trim')).toBeUndefined();
  });
});
