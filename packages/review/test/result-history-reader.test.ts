import { describe, expect, it, vi } from 'vitest';
import type { HistoricalResult } from '../src/result-history.js';
import {
  readBoundResultHistory,
  type BoundResultHistorySnapshot,
  type ResultHistoryBinding,
} from '../src/result-history-reader.js';

const head = 'a'.repeat(40);
const oldHead = 'b'.repeat(40);
const binding: ResultHistoryBinding = {
  tenantId: 'tenant-1',
  repositoryId: 42,
  pullRequestNumber: 7,
};
const current = {
  id: 'current',
  agentId: 'security',
  headSha: head,
  outcome: 'non_blocking' as const,
};
const staleBlocker = {
  id: 'old-blocker',
  agentId: 'security',
  headSha: oldHead,
  outcome: 'blocking' as const,
};
const snapshot = (
  results: readonly HistoricalResult[] = [current],
): BoundResultHistorySnapshot => ({
  binding,
  complete: true,
  results,
});

const read = (
  fixtureReader: () => Promise<BoundResultHistorySnapshot>,
  getCurrentHead = () => head,
) =>
  readBoundResultHistory({
    binding,
    expectedHeadSha: head,
    requiredAgents: ['security'],
    getCurrentHead,
    readFixture: fixtureReader,
  });

describe('bound result history reader', () => {
  it('returns complete current results and retains late stale blockers', async () => {
    await expect(read(async () => snapshot([staleBlocker, current]))).resolves.toEqual({
      status: 'available',
      history: [
        { ...staleBlocker, stale: true },
        { ...current, stale: false },
      ],
      conclusion: 'non_blocking',
    });
  });

  it('does not let stale success satisfy missing required current work', async () => {
    await expect(
      read(async () => snapshot([{ ...staleBlocker, outcome: 'non_blocking' }])),
    ).resolves.toEqual({
      status: 'available',
      history: [{ ...staleBlocker, outcome: 'non_blocking', stale: true }],
      conclusion: 'incomplete',
    });
  });

  it('returns unavailable when the inventory is partial or the exact binding differs', async () => {
    await expect(read(async () => ({ ...snapshot(), complete: false }))).resolves.toEqual({
      status: 'unavailable',
      reason: 'partial_inventory',
    });
    await expect(
      read(async () => ({ ...snapshot(), binding: { ...binding, repositoryId: 43 } })),
    ).resolves.toEqual({ status: 'unavailable', reason: 'scope_mismatch' });
  });

  it('rechecks the current head after the asynchronous read', async () => {
    let currentHead = head;
    const fixtureReader = vi.fn(async () => {
      currentHead = oldHead;
      return snapshot();
    });
    await expect(read(fixtureReader, () => currentHead)).resolves.toEqual({
      status: 'unavailable',
      reason: 'changed_head',
    });
  });

  it('returns unavailable when the fixture read fails or current work is bound to another head', async () => {
    await expect(read(async () => Promise.reject(new Error('offline')))).resolves.toEqual({
      status: 'unavailable',
      reason: 'read_failed',
    });
    await expect(
      read(async () => snapshot([{ ...current, headSha: oldHead }])),
    ).resolves.toMatchObject({ status: 'available', conclusion: 'incomplete' });
  });
});
