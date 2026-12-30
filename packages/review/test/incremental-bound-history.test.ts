import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowDocumentSchema } from '@ctr/core';
import { runIncrementalWorkflowSmoke } from '../src/incremental-workflow-smoke.js';
import {
  readBoundResultHistory,
  type BoundResultHistorySnapshot,
  type ResultHistoryBinding,
} from '../src/result-history-reader.js';
import type { HistoricalResult } from '../src/result-history.js';

const document = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-incremental-v1.json', import.meta.url),
    'utf8',
  ),
) as unknown;
const pin = createHash('sha256')
  .update(JSON.stringify(WorkflowDocumentSchema.parse(document)))
  .digest('hex');
const h1 = 'a'.repeat(40);
const h2 = 'b'.repeat(40);
const h3 = 'c'.repeat(40);
const binding: ResultHistoryBinding = {
  tenantId: 'tenant-1',
  repositoryId: 42,
  pullRequestNumber: 7,
};

const snapshot = (
  results: readonly HistoricalResult[],
  scope: ResultHistoryBinding = binding,
): BoundResultHistorySnapshot => ({ binding: scope, complete: true, results });

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

describe('incremental workflow with bound result history', () => {
  it('runs successive pinned pushes and reads confirmed specialist results at each authoritative head', async () => {
    let currentHead = h1;
    const results: HistoricalResult[] = [];
    const findings: { findingId: string; headSha: string; status: 'open' | 'closed' }[] = [];
    const runPush = async (input: {
      baseSha: string;
      headSha: string;
      changes: { path: string; previousPath?: string }[];
      agents: { id: string; paths: string[] }[];
    }) => {
      currentHead = input.headSha;
      const result = await runIncrementalWorkflowSmoke(
        document,
        pin,
        {
          ...input,
          findings: [
            { id: 'outside-change', status: 'open' },
            { id: 'already-closed', status: 'closed' },
          ],
        },
        {
          specialist: vi.fn(async ({ agentId, headSha }) => {
            results.push({
              id: `${headSha}-${agentId}`,
              agentId,
              headSha,
              outcome: agentId === 'old-owner' && headSha === h1 ? 'blocking' : 'non_blocking',
            });
            return { agentId, headSha, status: 'completed' as const };
          }),
          verify: vi.fn(async ({ findingId, headSha }) => {
            const verification = { findingId, headSha, status: 'open' as const };
            findings.push(verification);
            return verification;
          }),
        },
      );
      expect(result.outcome).toBe('completed');
      return result;
    };

    const first = await runPush({
      baseSha: '0'.repeat(40),
      headSha: h1,
      changes: [{ path: 'src/new.ts', previousPath: 'src/old.ts' }],
      agents: [
        { id: 'old-owner', paths: ['src/old.ts'] },
        { id: 'new-owner', paths: ['src/new.ts'] },
        { id: 'next-owner', paths: ['src/next.ts'] },
      ],
    });
    expect(first.plan?.agents).toEqual(['new-owner', 'old-owner']);
    expect(first.verifications).toEqual([
      { findingId: 'outside-change', headSha: h1, status: 'open' },
    ]);

    const atH1 = await readBoundResultHistory({
      binding,
      expectedHeadSha: h1,
      requiredAgents: ['new-owner', 'old-owner'],
      getCurrentHead: () => currentHead,
      readFixture: async () => snapshot(results),
    });
    expect(atH1).toMatchObject({ status: 'available', conclusion: 'blocking' });

    const second = await runPush({
      baseSha: h1,
      headSha: h2,
      changes: [{ path: 'src/next.ts' }],
      agents: [
        { id: 'old-owner', paths: ['src/old.ts'] },
        { id: 'new-owner', paths: ['src/new.ts'] },
        { id: 'next-owner', paths: ['src/next.ts'] },
      ],
    });
    expect(second.plan?.agents).toEqual(['next-owner']);
    expect(second.verifications).toEqual([
      { findingId: 'outside-change', headSha: h2, status: 'open' },
    ]);
    expect(findings).toEqual([
      { findingId: 'outside-change', headSha: h1, status: 'open' },
      { findingId: 'outside-change', headSha: h2, status: 'open' },
    ]);

    const atH2 = await readBoundResultHistory({
      binding,
      expectedHeadSha: h2,
      requiredAgents: ['next-owner'],
      getCurrentHead: () => currentHead,
      readFixture: async () => snapshot(results),
    });
    expect(atH2).toEqual({
      status: 'available',
      conclusion: 'non_blocking',
      history: [
        {
          id: `${h1}-new-owner`,
          agentId: 'new-owner',
          headSha: h1,
          outcome: 'non_blocking',
          stale: true,
        },
        {
          id: `${h1}-old-owner`,
          agentId: 'old-owner',
          headSha: h1,
          outcome: 'blocking',
          stale: true,
        },
        {
          id: `${h2}-next-owner`,
          agentId: 'next-owner',
          headSha: h2,
          outcome: 'non_blocking',
          stale: false,
        },
      ],
    });
    expect(findings).not.toEqual(expect.arrayContaining(results));
  });

  it('reports incomplete when required current specialist results are missing', async () => {
    const result = await readBoundResultHistory({
      binding,
      expectedHeadSha: h2,
      requiredAgents: ['new-owner', 'next-owner'],
      getCurrentHead: () => h2,
      readFixture: async () =>
        snapshot([
          { id: 'old-blocker', agentId: 'old-owner', headSha: h1, outcome: 'blocking' },
          { id: 'only-current', agentId: 'next-owner', headSha: h2, outcome: 'non_blocking' },
        ]),
    });
    expect(result).toMatchObject({ status: 'available', conclusion: 'incomplete' });
    expect(result.status === 'available' && result.history[0]).toMatchObject({ stale: true });
  });

  it('rejects a complete history read if another push advances the head while it waits', async () => {
    const pending = deferred<BoundResultHistorySnapshot>();
    let currentHead = h2;
    const reading = readBoundResultHistory({
      binding,
      expectedHeadSha: h2,
      requiredAgents: ['next-owner'],
      getCurrentHead: () => currentHead,
      readFixture: () => pending.promise,
    });
    currentHead = h3;
    pending.resolve(
      snapshot([
        { id: 'h2-next-clean', agentId: 'next-owner', headSha: h2, outcome: 'non_blocking' },
      ]),
    );
    await expect(reading).resolves.toEqual({ status: 'unavailable', reason: 'changed_head' });
  });
});
