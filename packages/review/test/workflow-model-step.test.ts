import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { executeWorkflowModelStep, type SyntheticTurnRequest } from '../src/workflow-model-step.js';

const binding = { tenantId: 'tenant', runId: 'run', headSha: 'a'.repeat(40) };
const model = { provider: 'provider', model: 'model', modelRevision: 'v1' };
const encodedContext = `ctr-shared-pr-context-v1\n${JSON.stringify({ formatVersion: 1, binding })}`;
const base = {
  formatVersion: 1,
  encodedContext,
  byteLength: Buffer.byteLength(encodedContext),
  contextHash: createHash('sha256').update(encodedContext).digest('hex'),
};
const node = {
  id: 'turn',
  type: 'model_turn',
  dependsOn: ['previous'],
  config: { ...model, context: 'fresh', timeoutMs: 1000, maxOutputTokens: 20, maxCostMicrousd: 50 },
};
const prior = {
  binding,
  turnId: 'previous',
  model,
  transcript: [{ role: 'assistant', content: 'private history' }],
};
const result = {
  binding,
  nodeId: node.id,
  model,
  output: 'answer',
  outputTokens: 10,
  costMicrousd: 20,
};
const input = () => ({ node, binding, base, budgetBytes: 10000, deadline: Date.now() + 5000 });

describe('offline workflow model step', () => {
  it('runs independent fresh turns and returns a bound outcome without transcript or output', async () => {
    const executor = vi.fn(async (_request: SyntheticTurnRequest) => result);
    const [a, b] = await Promise.all([
      executeWorkflowModelStep(input(), executor),
      executeWorkflowModelStep(input(), executor),
    ]);
    expect(a).toEqual(b);
    expect(a).toMatchObject({ nodeId: 'turn', binding, model, outputTokens: 10, costMicrousd: 20 });
    expect(JSON.stringify(a)).not.toContain('answer');
    expect(executor).toHaveBeenCalledTimes(2);
    expect(executor.mock.calls[0]![0].context.encodedContext).not.toContain('private history');
    expect(executor.mock.calls[0]![0]).toMatchObject({
      model,
      maxOutputTokens: 20,
      maxCostMicrousd: 50,
    });
  });
  it('uses the declared predecessor for continuation and refuses wrong prior or fresh prior before execution', async () => {
    const executor = vi.fn(async (_request: SyntheticTurnRequest) => result);
    const continued = {
      ...input(),
      node: { ...node, config: { ...node.config, context: 'continued' } },
      prior,
    };
    await executeWorkflowModelStep(continued, executor);
    expect(executor.mock.calls[0]![0].context.encodedContext).toContain('private history');
    for (const bad of [
      { ...prior, turnId: 'other' },
      { ...prior, model: { ...model, model: 'other' } },
      { ...prior, binding: { ...binding, headSha: 'b'.repeat(40) } },
    ]) {
      await expect(
        executeWorkflowModelStep({ ...continued, prior: bad }, executor),
      ).rejects.toThrow();
    }
    await expect(executeWorkflowModelStep({ ...input(), prior }, executor)).rejects.toThrow();
    expect(executor).toHaveBeenCalledTimes(1);
  });
  it('rejects mismatched and over-limit results', async () => {
    for (const bad of [
      { ...result, nodeId: 'other' },
      { ...result, binding: { ...binding, runId: 'other' } },
      { ...result, model: { ...model, modelRevision: 'other' } },
      { ...result, outputTokens: 21 },
      { ...result, costMicrousd: 51 },
      { ...result, outputTokens: -1 },
      { ...result, extra: true },
    ]) {
      await expect(executeWorkflowModelStep(input(), async () => bad)).rejects.toThrow();
    }
  });
  it('does not invoke expired or cancelled work and aborts late success', async () => {
    const executor = vi.fn(async (_request: SyntheticTurnRequest) => result);
    await expect(
      executeWorkflowModelStep({ ...input(), deadline: Date.now() - 1 }, executor),
    ).rejects.toThrow('deadline');
    const controller = new AbortController();
    controller.abort();
    await expect(
      executeWorkflowModelStep({ ...input(), signal: controller.signal }, executor),
    ).rejects.toThrow('cancelled');
    expect(executor).not.toHaveBeenCalled();
    let received: AbortSignal | undefined;
    let finish!: (value: typeof result) => void;
    const pending = executeWorkflowModelStep(
      { ...input(), deadline: Date.now() + 30 },
      ({ signal }) => {
        received = signal;
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
    );
    await expect(pending).rejects.toThrow('deadline');
    expect(received?.aborted).toBe(true);
    finish(result);
  });
  it('propagates upstream cancellation while work is pending', async () => {
    const controller = new AbortController();
    let received: AbortSignal | undefined;
    const pending = executeWorkflowModelStep(
      { ...input(), signal: controller.signal },
      ({ signal }) => {
        received = signal;
        return new Promise(() => {});
      },
    );
    await Promise.resolve();
    controller.abort();
    await expect(pending).rejects.toThrow('cancelled');
    expect(received?.aborted).toBe(true);
  });
  it('rejects invalid nodes and bases without executing, and propagates executor failure', async () => {
    const executor = vi.fn(async (_request: SyntheticTurnRequest) => result);
    await expect(
      executeWorkflowModelStep(
        {
          ...input(),
          node: { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
        },
        executor,
      ),
    ).rejects.toThrow();
    await expect(
      executeWorkflowModelStep(
        { ...input(), base: { ...base, contextHash: '0'.repeat(64) } },
        executor,
      ),
    ).rejects.toThrow();
    expect(executor).not.toHaveBeenCalled();
    await expect(
      executeWorkflowModelStep(input(), async () => {
        throw new Error('synthetic failure');
      }),
    ).rejects.toThrow('synthetic failure');
  });
  it('enforces the node timeout even when the caller deadline is later', async () => {
    let signal: AbortSignal | undefined;
    const pending = executeWorkflowModelStep(
      { ...input(), node: { ...node, config: { ...node.config, timeoutMs: 20 } } },
      (request) => {
        signal = request.signal;
        return new Promise(() => {});
      },
    );
    await expect(pending).rejects.toThrow('deadline');
    expect(signal?.aborted).toBe(true);
  });
  it('aborts pending work when the executor rejects after the deadline before the timer fires', async () => {
    vi.useFakeTimers();
    try {
      let signal: AbortSignal | undefined;
      const pending = executeWorkflowModelStep(input(), (request) => {
        signal = request.signal;
        vi.setSystemTime(request.deadline);
        return Promise.reject(new Error('synthetic failure'));
      });
      await expect(pending).rejects.toThrow('synthetic failure');
      expect(signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
