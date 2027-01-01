import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowDocumentSchema, type WorkflowCompletionLedger } from '@ctr/core';
import type { SyntheticTurnExecutor } from '@ctr/review';
import { createModelNodeDispatcher } from '../src/model-node-dispatch.js';

const binding = { tenantId: 'tenant', runId: 'run', headSha: 'a'.repeat(40) };
const model = { provider: 'provider', model: 'model', modelRevision: 'v1' };
const baseText = `ctr-shared-pr-context-v1\n${JSON.stringify({ formatVersion: 1, binding })}`;
const base = {
  formatVersion: 1,
  encodedContext: baseText,
  byteLength: Buffer.byteLength(baseText),
  contextHash: createHash('sha256').update(baseText).digest('hex'),
};
const config = { ...model, timeoutMs: 1000, maxOutputTokens: 20, maxCostMicrousd: 50 };
const document = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'parallel-turn-history-replay',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    {
      id: 'fresh-a',
      type: 'model_turn',
      dependsOn: ['start'],
      config: { ...config, context: 'fresh' },
    },
    {
      id: 'fresh-b',
      type: 'model_turn',
      dependsOn: ['start'],
      config: { ...config, context: 'fresh' },
    },
    {
      id: 'next-a',
      type: 'model_turn',
      dependsOn: ['fresh-a'],
      config: { ...config, context: 'continued' },
    },
    {
      id: 'next-b',
      type: 'model_turn',
      dependsOn: ['fresh-b'],
      config: { ...config, context: 'continued' },
    },
    { id: 'finish', type: 'finish', dependsOn: ['next-a', 'next-b'], config: {} },
  ],
});
const digest = 'b'.repeat(64);
const event = { type: 'pull_request' as const, admitted: true as const };
type Records = WorkflowCompletionLedger['records'];
type Request = Parameters<SyntheticTurnExecutor>[0];

function input(nodeId: string, records: Records) {
  return {
    document,
    contentDigest: digest,
    ledger: { key: document.key, version: document.version, contentDigest: digest, records },
    nodeId,
    event,
    outputs: Object.fromEntries(records.map((record) => [record.nodeId, {}])),
    copyOutput: structuredClone,
  };
}

function dispatcher(
  execute: SyntheticTurnExecutor,
  initial?: Parameters<typeof createModelNodeDispatcher>[0]['initial'],
  signal?: AbortSignal,
) {
  return createModelNodeDispatcher({
    binding,
    base,
    budgetBytes: 10000,
    deadline: Date.now() + 5000,
    execute,
    maxStoreBytes: 100000,
    initial: initial ?? [{ binding, nodeId: 'start', content: 'source' }],
    ...(signal ? { signal } : {}),
  });
}

function decoded(request: Request): Record<string, unknown> {
  const marker = 'ctr-workflow-turn-context-v1\n';
  expect(request.context.encodedContext.startsWith(marker)).toBe(true);
  return JSON.parse(request.context.encodedContext.slice(marker.length)) as Record<string, unknown>;
}

describe('parallel turn history replay', () => {
  it.each(['a-first', 'b-first'] as const)(
    'keeps parallel histories isolated through restart and pinned replay (%s)',
    async (order) => {
      const pending = new Map<string, (value: unknown) => void>();
      const requests = new Map<string, Request>();
      const execute: SyntheticTurnExecutor = (request) => {
        requests.set(request.nodeId, request);
        return new Promise((resolve) => pending.set(request.nodeId, resolve));
      };
      const firstInstance = dispatcher(execute);
      const start: Records = [{ nodeId: 'start', status: 'succeeded' }];
      const a = firstInstance.dispatch(input('fresh-a', start));
      const b = firstInstance.dispatch(input('fresh-b', start));
      await vi.waitFor(() => expect([...requests.keys()].sort()).toEqual(['fresh-a', 'fresh-b']));
      const finish = (id: string, output: string) =>
        pending.get(id)!({
          binding: requests.get(id)!.binding,
          nodeId: id,
          model: requests.get(id)!.model,
          output,
          outputTokens: 1,
          costMicrousd: 1,
        });
      for (const id of ['fresh-a', 'fresh-b']) {
        const payload = decoded(requests.get(id)!);
        expect(payload.mode).toBe('fresh');
        expect(payload).not.toHaveProperty('transcript');
      }
      const first = order === 'a-first' ? 'fresh-a' : 'fresh-b';
      const second = first === 'fresh-a' ? 'fresh-b' : 'fresh-a';
      finish(first, `private-${first}`);
      const firstResult = await (first === 'fresh-a' ? a : b);
      finish(second, `private-${second}`);
      const secondResult = await (second === 'fresh-a' ? a : b);
      expect(firstResult).toMatchObject({ outcome: 'succeeded' });
      expect(secondResult).toMatchObject({ outcome: 'succeeded' });
      if (firstResult.kind !== 'executed' || secondResult.kind !== 'executed')
        throw Error('missing result');

      const saved = [firstInstance.read('fresh-a')!, firstInstance.read('fresh-b')!];
      // Simulate a restart with restored material and the same immutable graph pins.
      const replay = dispatcher(execute, structuredClone(saved));
      const completed: Records = [
        ...start,
        { nodeId: 'fresh-a', status: 'succeeded' },
        { nodeId: 'fresh-b', status: 'succeeded' },
      ];
      const nextA = replay.dispatch(input('next-a', completed));
      const nextB = replay.dispatch(input('next-b', completed));
      await vi.waitFor(() =>
        expect([...requests.keys()].sort()).toEqual(['fresh-a', 'fresh-b', 'next-a', 'next-b']),
      );
      expect(decoded(requests.get('next-a')!)).toMatchObject({
        mode: 'continued',
        transcript: [{ role: 'assistant', content: 'private-fresh-a' }],
      });
      expect(decoded(requests.get('next-b')!)).toMatchObject({
        mode: 'continued',
        transcript: [{ role: 'assistant', content: 'private-fresh-b' }],
      });
      expect(JSON.stringify(decoded(requests.get('next-a')!))).not.toContain('private-fresh-b');
      expect(JSON.stringify(decoded(requests.get('next-b')!))).not.toContain('private-fresh-a');
      finish('next-a', 'done-a');
      finish('next-b', 'done-b');
      const [resultA, resultB] = await Promise.all([nextA, nextB]);
      expect(resultA).toMatchObject({ outcome: 'succeeded' });
      expect(resultB).toMatchObject({ outcome: 'succeeded' });
      expect(JSON.stringify([firstResult, secondResult, resultA, resultB])).not.toContain(
        'transcript',
      );
    },
  );

  it('bounds revision and head mismatches and cancellation without exposing transcript metadata', async () => {
    const start: Records = [{ nodeId: 'start', status: 'succeeded' }];
    for (const [label, override] of [
      ['revision', { model: { ...model, modelRevision: 'v2' } }],
      ['head', { binding: { ...binding, headSha: 'c'.repeat(40) } }],
    ] as const) {
      const subject = dispatcher(async (request) => {
        const result = {
          binding: request.binding,
          nodeId: request.nodeId,
          model: request.model,
          output: label,
          outputTokens: 1,
          costMicrousd: 1,
        };
        Object.assign(result, override);
        return result as never;
      });
      const result = await subject.dispatch(input('fresh-a', start));
      expect(result).toEqual({
        kind: 'executed',
        record: { nodeId: 'fresh-a', status: 'failed' },
        outcome: 'handler_failed',
      });
      expect(JSON.stringify(result)).not.toContain('transcript');
    }

    const controller = new AbortController();
    let release!: (value: unknown) => void;
    const subject = dispatcher(
      () =>
        new Promise((resolve) => {
          release = resolve;
          controller.abort();
        }),
      undefined,
      controller.signal,
    );
    const cancelled = await subject.dispatch(input('fresh-a', start));
    expect(cancelled).toEqual({
      kind: 'executed',
      record: { nodeId: 'fresh-a', status: 'failed' },
      outcome: 'handler_failed',
    });
    release({
      binding,
      nodeId: 'fresh-a',
      model,
      output: 'late',
      outputTokens: 1,
      costMicrousd: 1,
    });
    expect(subject.read('fresh-a')).toBeUndefined();
    expect(JSON.stringify(cancelled)).not.toContain('transcript');
  });
});
