import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { executeWorkflowModelStep, type SyntheticTurnRequest } from '../src/workflow-model-step.js';
import type {
  TurnContextLineagePorts,
  TurnContextLineageReadback,
} from '../src/turn-context-lineage.js';

const binding = { tenantId: 'ténant 🌍', runId: 'run', headSha: 'a'.repeat(40) };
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
const input = () => ({ node, binding, base, budgetBytes: 10000, deadline: Date.now() + 5000 });

function ports(overrides: Partial<TurnContextLineagePorts> = {}) {
  const records = new Map<
    string,
    {
      id: string;
      tenantId: string;
      runId: string;
      headSha: string;
      parentId: string;
      contentHash: string;
    }
  >();
  const writer = {
    write: vi.fn(async (request: Parameters<TurnContextLineagePorts['writer']['write']>[0]) => {
      const contentHash = createHash('sha256').update(request.encodedBytes).digest('hex');
      records.set(request.id, {
        id: request.id,
        tenantId: request.tenantId,
        runId: request.runId,
        headSha: request.headSha,
        parentId: request.parentId,
        contentHash,
      });
      return { id: request.id, contentHash };
    }),
  };
  const reader = {
    read: vi.fn(async (request: Parameters<TurnContextLineagePorts['reader']['read']>[0]) => {
      const stored = records.get(request.id);
      if (!stored) throw new Error('missing');
      return stored;
    }),
  };
  const value: TurnContextLineagePorts = {
    key: { ...binding, id: 'child', parentId: 'parent' },
    writer,
    reader,
    ...overrides,
  };
  return { value, writer, reader, records };
}

describe('turn context lineage decorator', () => {
  it('writes and reads back the exact multibyte UTF-8 context before execution', async () => {
    const lineage = ports();
    const execute = vi.fn(async (_request: SyntheticTurnRequest) => result);
    const outcome = await executeWorkflowModelStep({ ...input(), lineage: lineage.value }, execute);
    const exactBytes = new TextEncoder().encode(execute.mock.calls[0]![0].context.encodedContext);
    expect(lineage.writer.write).toHaveBeenCalledTimes(1);
    expect(lineage.reader.read).toHaveBeenCalledTimes(1);
    expect(lineage.writer.write.mock.calls[0]![0].encodedBytes).toEqual(exactBytes);
    expect(lineage.reader.read.mock.calls[0]![0].encodedBytes).toEqual(exactBytes);
    expect(lineage.writer.write.mock.invocationCallOrder[0]).toBeLessThan(
      lineage.reader.read.mock.invocationCallOrder[0]!,
    );
    expect(lineage.reader.read.mock.invocationCallOrder[0]).toBeLessThan(
      execute.mock.invocationCallOrder[0]!,
    );
    expect(outcome).not.toHaveProperty('contentHash');
    expect(JSON.stringify(outcome)).not.toContain(encodedContext);
  });

  it('refuses a wrong parent, altered bytes, or cross-run readback before execution', async () => {
    const scenarios = [
      {
        name: 'wrong parent',
        alter: (record: Record<string, unknown>) => ({ ...record, parentId: 'other' }),
      },
      {
        name: 'changed bytes',
        alter: (record: Record<string, unknown>) => ({ ...record, contentHash: '0'.repeat(64) }),
      },
      {
        name: 'cross-run readback',
        alter: (record: Record<string, unknown>) => ({ ...record, runId: 'other' }),
      },
    ];
    for (const scenario of scenarios) {
      const lineage = ports();
      lineage.value.reader.read = vi.fn(
        async () => scenario.alter(lineage.records.get('child')!) as TurnContextLineageReadback,
      );
      const execute = vi.fn(async (_request: SyntheticTurnRequest) => result);
      await expect(
        executeWorkflowModelStep({ ...input(), lineage: lineage.value }, execute),
      ).rejects.toThrow('Turn context lineage unavailable');
      expect(execute).not.toHaveBeenCalled();
      expect(lineage.writer.write.mock.calls[0]![0].encodedBytes).toBeInstanceOf(Uint8Array);
    }
  });

  it('does not invoke the executor after a failed write and keeps context out of errors', async () => {
    const lineage = ports();
    lineage.value.writer.write = vi.fn(async () => {
      throw new Error(`failed with ${encodedContext}`);
    });
    const execute = vi.fn(async (_request: SyntheticTurnRequest) => result);
    await expect(
      executeWorkflowModelStep({ ...input(), lineage: lineage.value }, execute),
    ).rejects.toThrow('Turn context lineage unavailable');
    expect(execute).not.toHaveBeenCalled();
  });

  it('accepts an identical replay with the same stable child identity', async () => {
    const lineage = ports();
    const execute = vi.fn(async (_request: SyntheticTurnRequest) => result);
    const first = await executeWorkflowModelStep({ ...input(), lineage: lineage.value }, execute);
    const replay = await executeWorkflowModelStep({ ...input(), lineage: lineage.value }, execute);
    expect(replay).toEqual(first);
    expect(lineage.writer.write).toHaveBeenCalledTimes(2);
    expect(lineage.reader.read).toHaveBeenCalledTimes(2);
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('honors cancellation before lineage writes', async () => {
    const lineage = ports();
    const controller = new AbortController();
    controller.abort();
    const execute = vi.fn(async (_request: SyntheticTurnRequest) => result);
    await expect(
      executeWorkflowModelStep(
        { ...input(), lineage: lineage.value, signal: controller.signal },
        execute,
      ),
    ).rejects.toThrow('cancelled');
    expect(lineage.writer.write).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  it('stops after a write is cancelled and skips readback and execution', async () => {
    const lineage = ports();
    const controller = new AbortController();
    lineage.value.writer.write = vi.fn(async (request) => {
      controller.abort();
      return {
        id: request.id,
        contentHash: createHash('sha256').update(request.encodedBytes).digest('hex'),
      };
    });
    const execute = vi.fn(async (_request: SyntheticTurnRequest) => result);
    await expect(
      executeWorkflowModelStep(
        { ...input(), lineage: lineage.value, signal: controller.signal },
        execute,
      ),
    ).rejects.toThrow('cancelled');
    expect(lineage.reader.read).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });
});
