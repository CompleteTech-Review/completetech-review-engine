import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowDocumentSchema } from '@ctr/core';
import { runIncrementalWorkflowSmoke } from '../src/incremental-workflow-smoke.js';
import { projectResultHistory, type HistoricalResult } from '../src/result-history.js';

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
const baseSha = '0'.repeat(40);
const head1 = 'a'.repeat(40);
const head2 = 'b'.repeat(40);

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const agents = [
  { id: 'auth', paths: ['src/auth.ts'] },
  { id: 'api', paths: ['src/api.ts'] },
  { id: 'docs', paths: ['docs/guide.md'] },
];

describe('incremental head transition', () => {
  it('keeps a late successful result from an earlier head stale and incomplete at the newer head', async () => {
    expect(digest(document)).toBe(pin);

    const firstVerifyStarted = deferred<void>();
    const releaseFirstVerify = deferred<{
      findingId: string;
      headSha: string;
      status: 'open' | 'closed';
    }>();

    const firstHandlers = {
      specialist: vi.fn(async (request: { agentId: string; headSha: string }) => ({
        ...request,
        status: 'completed' as const,
      })),
      verify: vi.fn(async (_request: { findingId: string; headSha: string }) => {
        firstVerifyStarted.resolve();
        return releaseFirstVerify.promise;
      }),
    };

    const secondHandlers = {
      specialist: vi.fn(async (request: { agentId: string; headSha: string }) => ({
        ...request,
        status: 'completed' as const,
      })),
      verify: vi.fn(async (request: { findingId: string; headSha: string }) => ({
        ...request,
        status: 'open' as const,
      })),
    };

    const firstRunPromise = runIncrementalWorkflowSmoke(
      document,
      pin,
      {
        baseSha,
        headSha: head1,
        changes: [{ path: 'src/auth.ts' }],
        agents,
        findings: [
          { id: 'finding-open-unchanged', status: 'open' },
          { id: 'finding-closed', status: 'closed' },
        ],
      },
      firstHandlers,
    );

    await firstVerifyStarted.promise;
    expect(firstHandlers.specialist.mock.calls.map(([req]) => req)).toEqual([
      { agentId: 'auth', headSha: head1 },
    ]);
    expect(firstHandlers.verify.mock.calls.map(([req]) => req)).toEqual([
      { findingId: 'finding-open-unchanged', headSha: head1 },
    ]);

    const secondResult = await runIncrementalWorkflowSmoke(
      document,
      pin,
      {
        baseSha: head1,
        headSha: head2,
        changes: [{ path: 'src/api.ts' }],
        agents,
        findings: [
          { id: 'finding-open-unchanged', status: 'open' },
          { id: 'finding-closed', status: 'closed' },
        ],
      },
      secondHandlers,
    );

    expect(secondResult.outcome).toBe('completed');
    expect(secondResult.trace).toEqual([
      'start',
      'previous-findings',
      'changed-code-verifier',
      'finish',
    ]);
    expect(secondResult.plan?.agents).toEqual(['api']);
    expect(secondHandlers.verify.mock.calls.map(([req]) => req)).toEqual([
      { findingId: 'finding-open-unchanged', headSha: head2 },
    ]);
    expect(secondResult.verifications).toEqual([
      { findingId: 'finding-open-unchanged', headSha: head2, status: 'open' },
    ]);

    const results: HistoricalResult[] = [
      { id: 'h2-api', agentId: 'api', headSha: head2, outcome: 'non_blocking' },
    ];
    const beforeLate = projectResultHistory({
      headSha: head2,
      requiredAgents: ['api', 'auth'],
      results,
    });
    expect(beforeLate.conclusion).toBe('incomplete');
    const beforeLateSnapshot = structuredClone(beforeLate.history);

    releaseFirstVerify.resolve({
      findingId: 'finding-open-unchanged',
      headSha: head1,
      status: 'closed',
    });
    const firstResult = await firstRunPromise;
    expect(firstResult.outcome).toBe('completed');
    expect(firstResult.verifications).toEqual([
      { findingId: 'finding-open-unchanged', headSha: head1, status: 'closed' },
    ]);

    const lateResult: HistoricalResult = {
      id: 'late-h1-auth',
      agentId: 'auth',
      headSha: head1,
      outcome: 'non_blocking',
    };
    results.push(lateResult);

    const afterLate = projectResultHistory({
      headSha: head2,
      requiredAgents: ['api', 'auth'],
      results,
    });
    expect(afterLate.conclusion).toBe('incomplete');
    expect(beforeLate.history).toEqual(beforeLateSnapshot);
    expect(afterLate.history).toEqual([
      { id: 'h2-api', agentId: 'api', headSha: head2, outcome: 'non_blocking', stale: false },
      { ...lateResult, stale: true },
    ]);
  });

  it('sends exact verification requests for open findings on unchanged paths', async () => {
    const handlers = {
      specialist: vi.fn(async (request: { agentId: string; headSha: string }) => ({
        ...request,
        status: 'completed' as const,
      })),
      verify: vi.fn(async (request: { findingId: string; headSha: string }) => ({
        ...request,
        status: 'open' as const,
      })),
    };

    const result = await runIncrementalWorkflowSmoke(
      document,
      pin,
      {
        baseSha: head1,
        headSha: head2,
        changes: [{ path: 'src/api.ts' }],
        agents,
        findings: [
          { id: 'unchanged-z', status: 'open' },
          { id: 'closed-item', status: 'closed' },
          { id: 'unchanged-a', status: 'open' },
        ],
      },
      handlers,
    );

    expect(result.outcome).toBe('completed');
    expect(handlers.specialist.mock.calls.map(([req]) => req)).toEqual([
      { agentId: 'api', headSha: head2 },
    ]);
    expect(handlers.verify.mock.calls.map(([req]) => req)).toEqual([
      { findingId: 'unchanged-a', headSha: head2 },
      { findingId: 'unchanged-z', headSha: head2 },
    ]);
    expect(result.verifications).toEqual([
      { findingId: 'unchanged-a', headSha: head2, status: 'open' },
      { findingId: 'unchanged-z', headSha: head2, status: 'open' },
    ]);
  });

  it('never dispatches specialists or verifiers for a malformed comparison', async () => {
    const malformedInputs = [
      {
        baseSha: head1,
        headSha: head1,
        changes: [{ path: 'src/api.ts' }],
        agents,
        findings: [{ id: 'open-1', status: 'open' as const }],
      },
      {
        baseSha: head1,
        headSha: head2,
        changes: [{ path: '../escape.ts' }],
        agents,
        findings: [{ id: 'open-1', status: 'open' as const }],
      },
    ];

    for (const input of malformedInputs) {
      const handlers = {
        specialist: vi.fn(async (request: { agentId: string; headSha: string }) => ({
          ...request,
          status: 'completed' as const,
        })),
        verify: vi.fn(async (request: { findingId: string; headSha: string }) => ({
          ...request,
          status: 'open' as const,
        })),
      };

      const result = await runIncrementalWorkflowSmoke(document, pin, input, handlers);
      expect(result.outcome).toBe('failed');
      expect(result.trace).toEqual(['start', 'previous-findings']);
      expect(result.plan).toBeUndefined();
      expect(result.verifications).toEqual([]);
      expect(result.graph.prevented).toEqual(['changed-code-verifier', 'finish']);
      expect(handlers.specialist).not.toHaveBeenCalled();
      expect(handlers.verify).not.toHaveBeenCalled();
    }
  });

  it('does not return a partial verification list when the second verification fails', async () => {
    const errorHandlers = {
      specialist: vi.fn(async (request: { agentId: string; headSha: string }) => ({
        ...request,
        status: 'completed' as const,
      })),
      verify: vi
        .fn()
        .mockResolvedValueOnce({ findingId: 'finding-1', headSha: head2, status: 'closed' })
        .mockRejectedValueOnce(new Error('verifier unavailable')),
    };

    const errorResult = await runIncrementalWorkflowSmoke(
      document,
      pin,
      {
        baseSha: head1,
        headSha: head2,
        changes: [{ path: 'src/api.ts' }],
        agents,
        findings: [
          { id: 'finding-1', status: 'open' },
          { id: 'finding-2', status: 'open' },
        ],
      },
      errorHandlers,
    );

    expect(errorResult.outcome).toBe('failed');
    expect(errorResult.trace).toEqual(['start', 'previous-findings', 'changed-code-verifier']);
    expect(errorResult.graph.prevented).toEqual(['finish']);
    expect(errorResult.verifications).toEqual([]);

    const staleHandlers = {
      specialist: vi.fn(async (request: { agentId: string; headSha: string }) => ({
        ...request,
        status: 'completed' as const,
      })),
      verify: vi
        .fn()
        .mockResolvedValueOnce({ findingId: 'finding-1', headSha: head2, status: 'closed' })
        .mockResolvedValueOnce({ findingId: 'finding-2', headSha: head1, status: 'closed' }),
    };

    const staleResult = await runIncrementalWorkflowSmoke(
      document,
      pin,
      {
        baseSha: head1,
        headSha: head2,
        changes: [{ path: 'src/api.ts' }],
        agents,
        findings: [
          { id: 'finding-1', status: 'open' },
          { id: 'finding-2', status: 'open' },
        ],
      },
      staleHandlers,
    );

    expect(staleResult.outcome).toBe('failed');
    expect(staleResult.trace).toEqual(['start', 'previous-findings', 'changed-code-verifier']);
    expect(staleResult.graph.prevented).toEqual(['finish']);
    expect(staleResult.verifications).toEqual([]);
  });
});
