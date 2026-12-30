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
const result = {
  binding,
  nodeId: node.id,
  model,
  output: 'answer',
  outputTokens: 10,
  costMicrousd: 20,
};

function replaceableInput(initialSignal: AbortSignal) {
  let signal = initialSignal;
  const value = {
    node,
    binding,
    base,
    budgetBytes: 10000,
    deadline: Date.now() + 5000,
  } as {
    node: unknown;
    binding: unknown;
    base: unknown;
    budgetBytes: number;
    deadline: number;
    signal?: AbortSignal;
  };
  Object.defineProperty(value, 'signal', { get: () => signal });
  return {
    value,
    replaceSignal(next: AbortSignal) {
      signal = next;
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

describe('workflow model step cancellation binding', () => {
  it('binds cancellation and listener cleanup to the initial signal across replacement and late completion', async () => {
    const original = new AbortController();
    const replacement = new AbortController();
    const changingInput = replaceableInput(original.signal);
    const work = deferred<unknown>();
    const remove = vi.spyOn(original.signal, 'removeEventListener');
    let request: SyntheticTurnRequest | undefined;
    const pending = executeWorkflowModelStep(changingInput.value, (value) => {
      request = value;
      return work.promise;
    });

    await Promise.resolve();
    changingInput.replaceSignal(replacement.signal);
    replacement.abort();
    expect(request?.signal.aborted).toBe(false);

    original.abort();
    await expect(pending).rejects.toThrow('cancelled');
    expect(request?.signal.aborted).toBe(true);
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
    const originalListener = remove.mock.calls.find(([type]) => type === 'abort')?.[1];
    expect(originalListener).toBeDefined();
    work.resolve(result);
    await Promise.resolve();

    const freshReplacement = new AbortController();
    const freshInput = replaceableInput(freshReplacement.signal);
    const fresh = await executeWorkflowModelStep(freshInput.value, async () => result);
    expect(fresh.status).toBe('completed');
  });

  it('removes the original listener when a replaced signal is aborted after successful execution', async () => {
    const original = new AbortController();
    const replacement = new AbortController();
    const changingInput = replaceableInput(original.signal);
    const remove = vi.spyOn(original.signal, 'removeEventListener');
    const executor = vi.fn(async (_request: SyntheticTurnRequest) => result);

    const pending = executeWorkflowModelStep(changingInput.value, executor);
    await Promise.resolve();
    changingInput.replaceSignal(replacement.signal);
    replacement.abort();
    await expect(pending).resolves.toMatchObject({ status: 'completed' });
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
    expect(executor).toHaveBeenCalledTimes(1);
  });
});
