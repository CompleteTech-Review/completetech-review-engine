import { describe, expect, it, vi } from 'vitest';
import {
  captureRequiredAgents,
  projectResultHistory,
  type HistoricalResult,
} from '../src/result-history.js';
import {
  readBoundResultHistory,
  type BoundResultHistorySnapshot,
  type ReadBoundResultHistoryInput,
  type ResultHistoryBinding,
} from '../src/result-history-reader.js';

const head = 'a'.repeat(40);
const oldHead = 'b'.repeat(40);
const binding: ResultHistoryBinding = {
  tenantId: 'tenant-1',
  repositoryId: 42,
  pullRequestNumber: 7,
};
const staleSpecialistSuccess: HistoricalResult = {
  id: 'old-specialist',
  agentId: 'specialist',
  headSha: oldHead,
  outcome: 'non_blocking',
};
const snapshot = (results: readonly HistoricalResult[]): BoundResultHistorySnapshot => ({
  binding,
  complete: true,
  results,
});
const input = (
  requiredAgents: readonly string[],
  readFixture: ReadBoundResultHistoryInput['readFixture'],
): ReadBoundResultHistoryInput => ({
  binding: { ...binding },
  expectedHeadSha: head,
  requiredAgents,
  getCurrentHead: () => head,
  readFixture,
});

const iteratorHidingSpecialist = (): string[] => {
  const agents = ['security', 'specialist'];
  Object.defineProperty(agents, Symbol.iterator, {
    value: function* () {
      yield 'security';
    },
  });
  return agents;
};

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

describe('required roster parity for result history', () => {
  it('keeps an iterator-hidden specialist required in both projection and bound reading', async () => {
    const requiredAgents = iteratorHidingSpecialist();
    const projected = projectResultHistory({
      headSha: head,
      requiredAgents,
      results: [staleSpecialistSuccess],
    });
    expect(projected).toEqual({
      history: [{ ...staleSpecialistSuccess, stale: true }],
      conclusion: 'incomplete',
    });

    await expect(
      readBoundResultHistory(input(requiredAgents, async () => snapshot([staleSpecialistSuccess]))),
    ).resolves.toEqual({ status: 'available', ...projected });
  });

  it('rejects sparse, duplicate, invalid and oversized rosters before fixture reading', async () => {
    const sparse = new Array<string>(2);
    sparse[0] = 'security';
    const invalidRosters = [sparse, ['security', 'security'], [' bad'], ['x'.repeat(257)]];
    const oversized = Array.from({ length: 257 }, (_, index) => `agent-${index}`);
    invalidRosters.push(oversized);

    for (const requiredAgents of invalidRosters) {
      expect(captureRequiredAgents(requiredAgents)).toBeUndefined();
      expect(() => projectResultHistory({ headSha: head, requiredAgents, results: [] })).toThrow(
        'Invalid result history',
      );
      const reader = vi.fn(async () => snapshot([]));
      await expect(readBoundResultHistory(input(requiredAgents, reader))).resolves.toEqual({
        status: 'unavailable',
        reason: 'scope_mismatch',
      });
      expect(reader).not.toHaveBeenCalled();
    }
  });

  it('captures changing roster entries once and uses the captured specialist', async () => {
    let reads = 0;
    const requiredAgents = ['placeholder'];
    Object.defineProperty(requiredAgents, '0', {
      configurable: true,
      get() {
        reads += 1;
        return reads === 1 ? 'specialist' : 'security';
      },
    });
    const result = await readBoundResultHistory(
      input(requiredAgents, async () => snapshot([staleSpecialistSuccess])),
    );

    expect(result).toEqual({
      status: 'available',
      history: [{ ...staleSpecialistSuccess, stale: true }],
      conclusion: 'incomplete',
    });
    expect(reads).toBe(1);
  });

  it('projects each changing result field from one captured value in both paths', async () => {
    const reads = { headSha: 0, outcome: 0 };
    const row = {
      id: 'security-current',
      agentId: 'security',
      get headSha() {
        reads.headSha += 1;
        return head;
      },
      get outcome() {
        reads.outcome += 1;
        return reads.outcome === 1 ? ('non_blocking' as const) : ('blocking' as const);
      },
    };
    const requiredAgents = ['security'];

    expect(projectResultHistory({ headSha: head, requiredAgents, results: [row] })).toEqual({
      history: [
        { id: row.id, agentId: row.agentId, headSha: head, outcome: 'non_blocking', stale: false },
      ],
      conclusion: 'non_blocking',
    });
    expect(reads).toEqual({ headSha: 1, outcome: 1 });

    reads.headSha = 0;
    reads.outcome = 0;
    await expect(
      readBoundResultHistory(input(requiredAgents, async () => snapshot([row]))),
    ).resolves.toEqual({
      status: 'available',
      history: [
        { id: row.id, agentId: row.agentId, headSha: head, outcome: 'non_blocking', stale: false },
      ],
      conclusion: 'non_blocking',
    });
    expect(reads).toEqual({ headSha: 1, outcome: 1 });
  });

  it('keeps the dense captured roster while the fixture read is pending and callers mutate inputs', async () => {
    const pending = deferred<BoundResultHistorySnapshot>();
    const requiredAgents = iteratorHidingSpecialist();
    const request = input(requiredAgents, () => pending.promise) as {
      binding: ResultHistoryBinding;
      expectedHeadSha: string;
      requiredAgents: string[];
      getCurrentHead: () => string;
      readFixture: ReadBoundResultHistoryInput['readFixture'];
    };
    const originalHead = vi.fn(() => head);
    request.getCurrentHead = originalHead;

    const reading = readBoundResultHistory(request);
    Object.assign(request.binding, { repositoryId: 99 });
    request.expectedHeadSha = oldHead;
    request.requiredAgents[0] = 'changed';
    request.readFixture = async () => snapshot([]);
    pending.resolve(snapshot([staleSpecialistSuccess]));

    await expect(reading).resolves.toEqual({
      status: 'available',
      history: [{ ...staleSpecialistSuccess, stale: true }],
      conclusion: 'incomplete',
    });
    expect(originalHead).toHaveBeenCalledTimes(2);
  });
});
