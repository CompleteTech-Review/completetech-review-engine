import { describe, expect, it, vi } from 'vitest';
import type { HistoricalResult } from '../src/result-history.js';
import {
  readBoundResultHistory,
  type BoundResultHistorySnapshot,
  type ReadBoundResultHistoryInput,
  type ResultHistoryBinding,
} from '../src/result-history-reader.js';

const head = 'a'.repeat(40);
const replacementHead = 'b'.repeat(40);
const binding: ResultHistoryBinding = {
  tenantId: 'tenant-1',
  repositoryId: 42,
  pullRequestNumber: 7,
};
const replacementBinding: ResultHistoryBinding = {
  ...binding,
  repositoryId: 43,
};
const result: HistoricalResult = {
  id: 'current',
  agentId: 'security',
  headSha: head,
  outcome: 'non_blocking',
};
const snapshot = (
  scope: ResultHistoryBinding = binding,
  results: readonly HistoricalResult[] = [result],
): BoundResultHistorySnapshot => ({ binding: scope, complete: true, results });

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

const input = (
  overrides: Partial<ReadBoundResultHistoryInput> = {},
): ReadBoundResultHistoryInput => ({
  binding: { ...binding },
  expectedHeadSha: head,
  requiredAgents: ['security'],
  getCurrentHead: () => head,
  readFixture: async () => snapshot(),
  ...overrides,
});

describe('bound result history read snapshot', () => {
  it('keeps the validated request captured while a fixture read is pending', async () => {
    const pending = deferred<BoundResultHistorySnapshot>();
    const originalHeadReader = vi.fn(() => head);
    const replacementHeadReader = vi.fn(() => replacementHead);
    const originalReader = vi.fn(() => pending.promise);
    const replacementReader = vi.fn(async () => snapshot(replacementBinding));
    const request = input({
      getCurrentHead: originalHeadReader,
      readFixture: originalReader,
    }) as {
      binding: ResultHistoryBinding;
      expectedHeadSha: string;
      requiredAgents: string[];
      getCurrentHead: () => string;
      readFixture: ReadBoundResultHistoryInput['readFixture'];
    };

    const reading = readBoundResultHistory(request);
    Object.assign(request.binding, { repositoryId: replacementBinding.repositoryId });
    request.expectedHeadSha = replacementHead;
    request.requiredAgents.splice(0, request.requiredAgents.length);
    request.getCurrentHead = replacementHeadReader;
    request.readFixture = replacementReader;
    pending.resolve(snapshot(replacementBinding));

    await expect(reading).resolves.toEqual({ status: 'unavailable', reason: 'scope_mismatch' });
    expect(originalReader).toHaveBeenCalledWith(binding);
    expect(originalHeadReader).toHaveBeenCalledTimes(2);
    expect(replacementHeadReader).not.toHaveBeenCalled();
    expect(replacementReader).not.toHaveBeenCalled();
  });

  it('keeps a removed required agent in the captured roster', async () => {
    const pending = deferred<BoundResultHistorySnapshot>();
    const request = input({
      requiredAgents: ['security', 'quality'],
      readFixture: () => pending.promise,
    }) as {
      requiredAgents: string[];
    } & ReadBoundResultHistoryInput;

    const reading = readBoundResultHistory(request);
    request.requiredAgents.splice(1, 1);
    pending.resolve(snapshot());

    await expect(reading).resolves.toEqual({
      status: 'available',
      history: [{ ...result, stale: false }],
      conclusion: 'incomplete',
    });
  });
});
