import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  MAX_TURN_LINEAGE_BYTES,
  withTurnLineageBeforeExecution,
  type TurnLineageRecordRequest,
  type TurnLineageReceipt,
  type TurnLineageWriter,
} from '../src/turn-lineage.js';
import { executeWorkflowModelStep, type SyntheticTurnRequest } from '../src/workflow-model-step.js';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const RUN_ID = '22222222-2222-4222-8222-222222222222';
const HEAD_SHA = 'a'.repeat(40);
const PARENT_A = '33333333-3333-4333-8333-333333333333';
const PARENT_B = '44444444-4444-4444-8444-444444444444';
const CHILD_A = '55555555-5555-4555-8555-555555555555';
const CHILD_B = '66666666-6666-4666-8666-666666666666';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;

const binding = { tenantId: TENANT_ID, runId: RUN_ID, headSha: HEAD_SHA };
const model = { provider: 'provider', model: 'model', modelRevision: 'v1' };
const encodedBase = `ctr-shared-pr-context-v1\n${JSON.stringify({ formatVersion: 1, binding })}`;
const base = {
  formatVersion: 1,
  encodedContext: encodedBase,
  byteLength: Buffer.byteLength(encodedBase, 'utf8'),
  contextHash: createHash('sha256').update(encodedBase, 'utf8').digest('hex'),
};
const freshNode = {
  id: 'turn-fresh',
  type: 'model_turn',
  dependsOn: ['previous'],
  config: { ...model, context: 'fresh', timeoutMs: 1000, maxOutputTokens: 20, maxCostMicrousd: 50 },
};
const continuedNode = {
  id: 'turn-continued',
  type: 'model_turn',
  dependsOn: ['previous'],
  config: {
    ...model,
    context: 'continued',
    timeoutMs: 1000,
    maxOutputTokens: 20,
    maxCostMicrousd: 50,
  },
};
const prior = {
  binding,
  turnId: 'previous',
  model,
  transcript: [{ role: 'assistant', content: 'private history' }],
};

function makeResult(nodeId: string) {
  return {
    binding,
    nodeId,
    model,
    output: 'answer',
    outputTokens: 10,
    costMicrousd: 20,
  };
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

interface StoredRow {
  tenantId: string;
  runId: string;
  headSha: string;
  parentId: string;
  id: string;
  contentHash: string;
  bytes: Uint8Array;
}

/**
 * Local storage double shaped like packages/db createDerivedContextLineageWriter.
 * Validates immutable identity fields and byte limits, enforces existing parent,
 * supports idempotent byte-for-byte replay, and rejects conflicting retries.
 */
function createLocalLineageStore(initialParents: readonly string[]) {
  const parents = new Set(initialParents);
  const rows = new Map<string, StoredRow>();
  const calls: TurnLineageRecordRequest[] = [];

  const writer: TurnLineageWriter = {
    async write(
      request: TurnLineageRecordRequest,
      signal?: AbortSignal,
    ): Promise<TurnLineageReceipt> {
      calls.push(request);
      try {
        if (
          !request ||
          !UUID.test(request.tenantId) ||
          !UUID.test(request.runId) ||
          !UUID.test(request.id) ||
          !UUID.test(request.parentId) ||
          request.id === request.parentId ||
          !SHA.test(request.headSha) ||
          !(request.encodedBytes instanceof Uint8Array) ||
          request.encodedBytes.byteLength < 1 ||
          request.encodedBytes.byteLength > MAX_TURN_LINEAGE_BYTES
        ) {
          throw new Error();
        }
        const snapshot = Uint8Array.from(request.encodedBytes);
        const contentHash = sha256Hex(snapshot);
        signal?.throwIfAborted();
        const key = `${request.tenantId}:${request.id}`;
        const existing = rows.get(key);
        if (existing) {
          if (
            existing.tenantId !== request.tenantId ||
            existing.runId !== request.runId ||
            existing.headSha !== request.headSha ||
            existing.parentId !== request.parentId ||
            existing.contentHash !== contentHash
          ) {
            throw new Error();
          }
          signal?.throwIfAborted();
          return { id: existing.id, contentHash: existing.contentHash };
        }
        if (!parents.has(`${request.tenantId}:${request.parentId}`)) {
          throw new Error();
        }
        rows.set(key, {
          tenantId: request.tenantId,
          runId: request.runId,
          headSha: request.headSha,
          parentId: request.parentId,
          id: request.id,
          contentHash,
          bytes: snapshot,
        });
        parents.add(key);
        signal?.throwIfAborted();
        return { id: request.id, contentHash };
      } catch {
        throw new Error('Derived context lineage unavailable');
      }
    },
  };

  return { writer, rows, calls };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('turn lineage before execution', () => {
  it('records exact UTF-8 context bytes before invoking a fresh turn executor', async () => {
    const store = createLocalLineageStore([`${TENANT_ID}:${PARENT_A}`]);
    const events: string[] = [];
    const writer: TurnLineageWriter = {
      async write(request, signal) {
        events.push('write:start');
        const receipt = await store.writer.write(request, signal);
        events.push('write:done');
        return receipt;
      },
    };
    const executor = vi.fn(async (request: SyntheticTurnRequest) => {
      events.push('execute');
      expect(store.calls).toHaveLength(1);
      const recordedBytes = Buffer.from(store.calls[0]!.encodedBytes);
      expect(recordedBytes.equals(Buffer.from(request.context.encodedContext, 'utf8'))).toBe(true);
      expect(request.context.encodedContext).not.toContain('private history');
      return makeResult(freshNode.id);
    });

    const outcome = await executeWorkflowModelStep(
      { node: freshNode, binding, base, budgetBytes: 10000, deadline: Date.now() + 5000 },
      withTurnLineageBeforeExecution({
        writer,
        lineage: { parentId: PARENT_A, id: CHILD_A },
        execute: executor,
      }),
    );

    expect(outcome.status).toBe('completed');
    expect(events).toEqual(['write:start', 'write:done', 'execute']);
    expect(executor).toHaveBeenCalledTimes(1);
    const saved = store.rows.get(`${TENANT_ID}:${CHILD_A}`);
    expect(saved).toBeDefined();
    expect(saved!.parentId).toBe(PARENT_A);
    expect(saved!.contentHash).toBe(sha256Hex(store.calls[0]!.encodedBytes));
  });

  it('records exact UTF-8 context bytes for a continued turn including transcript', async () => {
    const store = createLocalLineageStore([`${TENANT_ID}:${PARENT_A}`]);
    const executor = vi.fn(async (request: SyntheticTurnRequest) => {
      const recorded = Buffer.from(store.calls[0]!.encodedBytes).toString('utf8');
      expect(recorded).toBe(request.context.encodedContext);
      expect(recorded).toContain('private history');
      return makeResult(continuedNode.id);
    });

    const outcome = await executeWorkflowModelStep(
      {
        node: continuedNode,
        binding,
        base,
        prior,
        budgetBytes: 10000,
        deadline: Date.now() + 5000,
      },
      withTurnLineageBeforeExecution({
        writer: store.writer,
        lineage: { parentId: PARENT_A, id: CHILD_A },
        execute: executor,
      }),
    );

    expect(outcome.status).toBe('completed');
    expect(executor).toHaveBeenCalledTimes(1);
    expect(store.rows.get(`${TENANT_ID}:${CHILD_A}`)?.parentId).toBe(PARENT_A);
  });

  it('allows byte-for-byte replay and refuses conflicting replay without executing', async () => {
    const store = createLocalLineageStore([`${TENANT_ID}:${PARENT_A}`]);
    const executor = vi.fn(async () => makeResult(freshNode.id));
    const stepInput = () => ({
      node: freshNode,
      binding,
      base,
      budgetBytes: 10000,
      deadline: Date.now() + 5000,
    });

    await executeWorkflowModelStep(
      stepInput(),
      withTurnLineageBeforeExecution({
        writer: store.writer,
        lineage: { parentId: PARENT_A, id: CHILD_A },
        execute: executor,
      }),
    );
    await executeWorkflowModelStep(
      stepInput(),
      withTurnLineageBeforeExecution({
        writer: store.writer,
        lineage: { parentId: PARENT_A, id: CHILD_A },
        execute: executor,
      }),
    );
    expect(executor).toHaveBeenCalledTimes(2);
    expect(store.calls).toHaveLength(2);
    expect(
      Buffer.from(store.calls[0]!.encodedBytes).equals(Buffer.from(store.calls[1]!.encodedBytes)),
    ).toBe(true);

    // Same child ID with continued context (different bytes) must be rejected before execution.
    await expect(
      executeWorkflowModelStep(
        {
          node: continuedNode,
          binding,
          base,
          prior,
          budgetBytes: 10000,
          deadline: Date.now() + 5000,
        },
        withTurnLineageBeforeExecution({
          writer: store.writer,
          lineage: { parentId: PARENT_A, id: CHILD_A },
          execute: executor,
        }),
      ),
    ).rejects.toThrow();
    expect(executor).toHaveBeenCalledTimes(2);
  });

  it('refuses mismatched receipt id or digest before invoking the executor', async () => {
    const executor = vi.fn(async () => makeResult(freshNode.id));
    const stepInput = () => ({
      node: freshNode,
      binding,
      base,
      budgetBytes: 10000,
      deadline: Date.now() + 5000,
    });

    const wrongIdWriter: TurnLineageWriter = {
      async write(request) {
        return { id: CHILD_B, contentHash: sha256Hex(request.encodedBytes) };
      },
    };
    await expect(
      executeWorkflowModelStep(
        stepInput(),
        withTurnLineageBeforeExecution({
          writer: wrongIdWriter,
          lineage: { parentId: PARENT_A, id: CHILD_A },
          execute: executor,
        }),
      ),
    ).rejects.toThrow('lineage_mismatch');

    const wrongHashWriter: TurnLineageWriter = {
      async write(request) {
        return { id: request.id, contentHash: '0'.repeat(64) };
      },
    };
    await expect(
      executeWorkflowModelStep(
        stepInput(),
        withTurnLineageBeforeExecution({
          writer: wrongHashWriter,
          lineage: { parentId: PARENT_A, id: CHILD_A },
          execute: executor,
        }),
      ),
    ).rejects.toThrow('lineage_mismatch');

    expect(executor).not.toHaveBeenCalled();
  });

  it('rejects contexts above the 4 MiB lineage writer limit without writing or executing', async () => {
    const store = createLocalLineageStore([`${TENANT_ID}:${PARENT_A}`]);
    const executor = vi.fn(async () => makeResult(continuedNode.id));
    const oversizePrior = {
      ...prior,
      transcript: [{ role: 'assistant' as const, content: 'x'.repeat(MAX_TURN_LINEAGE_BYTES) }],
    };

    await expect(
      executeWorkflowModelStep(
        {
          node: continuedNode,
          binding,
          base,
          prior: oversizePrior,
          budgetBytes: 8_388_608,
          deadline: Date.now() + 5000,
        },
        withTurnLineageBeforeExecution({
          writer: store.writer,
          lineage: { parentId: PARENT_A, id: CHILD_A },
          execute: executor,
        }),
      ),
    ).rejects.toThrow('context_too_large');

    expect(store.calls).toHaveLength(0);
    expect(executor).not.toHaveBeenCalled();
  });

  it('includes delayed writes in the deadline budget and skips execution when timed out', async () => {
    const gate = deferred<TurnLineageReceipt>();
    let observedSignal: AbortSignal | undefined;
    const executor = vi.fn(async () => makeResult(freshNode.id));
    const writer: TurnLineageWriter = {
      write(_request, signal) {
        observedSignal = signal;
        return gate.promise;
      },
    };

    const pending = executeWorkflowModelStep(
      { node: freshNode, binding, base, budgetBytes: 10000, deadline: Date.now() + 30 },
      withTurnLineageBeforeExecution({
        writer,
        lineage: { parentId: PARENT_A, id: CHILD_A },
        execute: executor,
      }),
    );

    await expect(pending).rejects.toThrow('deadline_exceeded');
    expect(observedSignal?.aborted).toBe(true);
    gate.resolve({ id: CHILD_A, contentHash: '0'.repeat(64) });
    await Promise.resolve();
    expect(executor).not.toHaveBeenCalled();
  });

  it('propagates parent cancellation during write and skips execution', async () => {
    const controller = new AbortController();
    const gate = deferred<TurnLineageReceipt>();
    let observedSignal: AbortSignal | undefined;
    const executor = vi.fn(async () => makeResult(freshNode.id));
    const writer: TurnLineageWriter = {
      write(_request, signal) {
        observedSignal = signal;
        return gate.promise;
      },
    };

    const pending = executeWorkflowModelStep(
      {
        node: freshNode,
        binding,
        base,
        budgetBytes: 10000,
        deadline: Date.now() + 5000,
        signal: controller.signal,
      },
      withTurnLineageBeforeExecution({
        writer,
        lineage: { parentId: PARENT_A, id: CHILD_A },
        execute: executor,
      }),
    );

    await Promise.resolve();
    controller.abort();
    await expect(pending).rejects.toThrow('cancelled');
    expect(observedSignal?.aborted).toBe(true);
    gate.resolve({ id: CHILD_A, contentHash: '0'.repeat(64) });
    await Promise.resolve();
    expect(executor).not.toHaveBeenCalled();
  });

  it('records parallel siblings with distinct parents independently', async () => {
    const store = createLocalLineageStore([`${TENANT_ID}:${PARENT_A}`, `${TENANT_ID}:${PARENT_B}`]);
    const siblingA = { ...freshNode, id: 'sibling-a' };
    const siblingB = { ...continuedNode, id: 'sibling-b' };
    const executorA = vi.fn(async () => makeResult(siblingA.id));
    const executorB = vi.fn(async () => makeResult(siblingB.id));

    const [outA, outB] = await Promise.all([
      executeWorkflowModelStep(
        { node: siblingA, binding, base, budgetBytes: 10000, deadline: Date.now() + 5000 },
        withTurnLineageBeforeExecution({
          writer: store.writer,
          lineage: { parentId: PARENT_A, id: CHILD_A },
          execute: executorA,
        }),
      ),
      executeWorkflowModelStep(
        {
          node: siblingB,
          binding,
          base,
          prior,
          budgetBytes: 10000,
          deadline: Date.now() + 5000,
        },
        withTurnLineageBeforeExecution({
          writer: store.writer,
          lineage: { parentId: PARENT_B, id: CHILD_B },
          execute: executorB,
        }),
      ),
    ]);

    expect(outA.nodeId).toBe('sibling-a');
    expect(outB.nodeId).toBe('sibling-b');
    expect(executorA).toHaveBeenCalledTimes(1);
    expect(executorB).toHaveBeenCalledTimes(1);
    const rowA = store.rows.get(`${TENANT_ID}:${CHILD_A}`);
    const rowB = store.rows.get(`${TENANT_ID}:${CHILD_B}`);
    expect(rowA?.parentId).toBe(PARENT_A);
    expect(rowB?.parentId).toBe(PARENT_B);
    expect(rowA?.contentHash).not.toBe(rowB?.contentHash);
  });

  it('rejects invalid lineage identities before writing or executing', () => {
    const store = createLocalLineageStore([`${TENANT_ID}:${PARENT_A}`]);
    const executor = vi.fn(async () => makeResult(freshNode.id));
    expect(() =>
      withTurnLineageBeforeExecution({
        writer: store.writer,
        lineage: { parentId: PARENT_A, id: PARENT_A },
        execute: executor,
      }),
    ).toThrow('invalid_lineage');
    expect(() =>
      withTurnLineageBeforeExecution({
        writer: store.writer,
        lineage: { parentId: 'not-a-uuid', id: CHILD_A },
        execute: executor,
      }),
    ).toThrow('invalid_lineage');
  });
});
