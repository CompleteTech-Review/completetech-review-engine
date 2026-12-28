import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowDocumentSchema } from '@ctr/core';
import { runIncrementalWorkflowSmoke } from '../src/incremental-workflow-smoke.js';

const document = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-incremental-v1.json', import.meta.url),
    'utf8',
  ),
) as unknown;
const digest = (value: unknown) =>
  createHash('sha256')
    .update(JSON.stringify(WorkflowDocumentSchema.parse(value)))
    .digest('hex');
const pin = '9a6f0e518b1d35bc0ebfdee6f1e45fbf471a9378ca0d45d7f3b38419f14f80e5';
const baseSha = 'a'.repeat(40);
const headSha = 'b'.repeat(40);
const fixture = {
  baseSha,
  headSha,
  changes: [{ path: 'new.ts', previousPath: 'old.ts' }],
  agents: [
    { id: 'old', paths: ['old.ts'] },
    { id: 'new', paths: ['new.ts'] },
    { id: 'unrelated', paths: ['elsewhere.ts'] },
  ],
  findings: [
    { id: 'outside', status: 'open' as const },
    { id: 'closed', status: 'closed' as const },
  ],
};
const handlers = () => ({
  specialist: vi.fn(async (request: { agentId: string; headSha: string }) => ({
    ...request,
    status: 'completed' as const,
  })),
  verify: vi.fn(async (request: { findingId: string; headSha: string }) => ({
    ...request,
    status: 'open' as const,
  })),
});

describe('incremental workflow smoke', () => {
  it('validates and runs the pinned changed fixture, tracing each stage', async () => {
    expect(WorkflowDocumentSchema.parse(document)).toEqual(document);
    expect(digest(document)).toBe(pin);
    const injected = handlers();
    const result = await runIncrementalWorkflowSmoke(document, pin, fixture, injected);
    expect(result.outcome).toBe('completed');
    expect(result.trace).toEqual(['start', 'previous-findings', 'changed-code-verifier', 'finish']);
    expect(result.plan?.agents).toEqual(['new', 'old']);
    expect(injected.specialist.mock.calls.map(([x]) => x)).toEqual([
      { agentId: 'new', headSha },
      { agentId: 'old', headSha },
    ]);
    expect(injected.verify.mock.calls.map(([x]) => x)).toEqual([{ findingId: 'outside', headSha }]);
    expect(result.verifications).toEqual([{ findingId: 'outside', headSha, status: 'open' }]);
    expect(result.graph).toEqual({
      ready: [],
      waiting: [],
      prevented: [],
      completed: ['changed-code-verifier', 'finish', 'previous-findings', 'start'],
    });
  });
  it('runs a clean fixture through the actual graph without invoking work', async () => {
    const injected = handlers();
    const result = await runIncrementalWorkflowSmoke(
      document,
      pin,
      { ...fixture, changes: [], findings: [] },
      injected,
    );
    expect(result.outcome).toBe('completed');
    expect(result.trace).toEqual(['start', 'previous-findings', 'changed-code-verifier', 'finish']);
    expect(result.plan?.agents).toEqual([]);
    expect(result.verifications).toEqual([]);
    expect(injected.specialist).not.toHaveBeenCalled();
    expect(injected.verify).not.toHaveBeenCalled();
  });
  it('fails the verifier stage on a stale response and prevents finish', async () => {
    const injected = handlers();
    injected.verify.mockImplementation(async (request) => ({
      ...request,
      headSha: baseSha,
      status: 'open',
    }));
    const result = await runIncrementalWorkflowSmoke(document, pin, fixture, injected);
    expect(result.outcome).toBe('failed');
    expect(result.trace).toEqual(['start', 'previous-findings', 'changed-code-verifier']);
    expect(result.graph.prevented).toEqual(['finish']);
    expect(result.verifications).toEqual([]);
  });
  it('fails closed on handler errors and invalid responses', async () => {
    const injected = handlers();
    injected.specialist.mockRejectedValue(new Error('unavailable'));
    const result = await runIncrementalWorkflowSmoke(document, pin, fixture, injected);
    expect(result.outcome).toBe('failed');
    expect(result.graph.prevented).toEqual(['finish']);
    expect(injected.verify).not.toHaveBeenCalled();
  });
  it('rejects unpinned or unsupported graphs before handlers run', async () => {
    const injected = handlers();
    await expect(
      runIncrementalWorkflowSmoke(document, '0'.repeat(64), fixture, injected),
    ).rejects.toThrow();
    const changed = structuredClone(document) as {
      nodes: { config: { maxIterations?: number } }[];
    };
    changed.nodes[2]!.config.maxIterations = 2;
    await expect(
      runIncrementalWorkflowSmoke(changed, digest(changed), fixture, injected),
    ).rejects.toThrow();
    expect(injected.specialist).not.toHaveBeenCalled();
    expect(injected.verify).not.toHaveBeenCalled();
  });
});
