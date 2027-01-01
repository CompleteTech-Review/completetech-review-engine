import { describe, expect, it, vi } from 'vitest';
import { driveProjectPartialWriteReceipt } from '../src/paced-plan-writes.js';
import type { ReceiptEvidence } from '../src/partial-write-receipt.js';
import type { DiffEntry } from '../src/plan-object-diff.js';

const binding = { repository: 'repo', session: 'session', version: 1, digest: 'draft' };
const object = (entry: DiffEntry, id = entry.key) => ({ key: entry.key, id, digest: entry.digest });

function fixture(plan: DiffEntry[], persistenceDelays: number[], start = 0) {
  let now = start;
  let persistIndex = 0;
  const objects = new Map<DiffEntry['key'], ReturnType<typeof object>>();
  const dispatchTimes: number[] = [];
  const waits: number[] = [];
  const evidence: ReceiptEvidence[] = [];
  const ports = {
    clock: {
      now: () => now,
      waitUntil: async (deadline: number) => {
        waits.push(deadline);
        now = Math.max(now, deadline);
      },
    },
    persistEvidence: vi.fn(async (event: ReceiptEvidence) => {
      evidence.push(event);
      now += persistenceDelays[persistIndex++] ?? 0;
    }),
    write: vi.fn(async (entry: DiffEntry) => {
      dispatchTimes.push(now);
      objects.set(entry.key, object(entry, entry.action === 'update' ? entry.id : '1'));
    }),
    readBack: vi.fn(async (key: DiffEntry['key']) => objects.get(key) ?? null),
  };
  return { ports, dispatchTimes, waits, evidence };
}

describe('planner mutation dispatch spacing', () => {
  it('spaces actual calls after slow evidence persistence, across a no-op and lost response', async () => {
    const first: DiffEntry = { key: 'label:first', digest: 'a', action: 'create' };
    const noop: DiffEntry = { key: 'milestone:noop', digest: 'n', action: 'no_op', id: 'n1' };
    const second: DiffEntry = { key: 'label:second', digest: 'b', action: 'create' };
    const third: DiffEntry = { key: 'label:third', digest: 'c', action: 'create' };
    const f = fixture([first, noop, second, third], [12, 0, 0, 2, 0, 8]);
    f.ports.readBack.mockImplementation(async (key) =>
      key === noop.key
        ? object(noop, 'n1')
        : f.evidence.some((event) => event.type === 'begin_write' && event.key === key)
          ? { key, id: key, digest: key === first.key ? 'a' : key === second.key ? 'b' : 'c' }
          : null,
    );
    f.ports.write.mockImplementationOnce(async () => {
      f.dispatchTimes.push(f.ports.clock.now());
      // The remote accepted the write even though its response was lost.
      f.ports.readBack.mockImplementation(async (key) =>
        key === noop.key
          ? object(noop, 'n1')
          : { key, id: key, digest: key === first.key ? 'a' : key === second.key ? 'b' : 'c' },
      );
      throw new Error('response lost');
    });

    const result = await driveProjectPartialWriteReceipt({
      binding,
      plan: [first, noop, second, third],
      evidence: [],
      ports: f.ports,
      minimumWriteIntervalMs: 10,
      notBeforeMs: 48,
    });

    expect(f.dispatchTimes).toEqual([60, 72, 90]);
    expect(f.dispatchTimes[1]! - f.dispatchTimes[0]!).toBeGreaterThanOrEqual(10);
    expect(f.dispatchTimes[2]! - f.dispatchTimes[1]!).toBeGreaterThanOrEqual(10);
    expect(f.waits).toEqual([48, 70, 82]);
    expect(result.receipt.firstUnresolved).toBeNull();
    expect(f.ports.write).toHaveBeenCalledTimes(3);
  });

  it('rejects an unrepresentable interval deadline before dispatching another mutation', async () => {
    const entries: DiffEntry[] = [
      { key: 'label:first', digest: 'a', action: 'create' },
      { key: 'label:second', digest: 'b', action: 'create' },
    ];
    const f = fixture(entries, [0, 0], Number.MAX_SAFE_INTEGER);
    await expect(
      driveProjectPartialWriteReceipt({
        binding,
        plan: entries,
        evidence: [],
        ports: f.ports,
        minimumWriteIntervalMs: 1,
      }),
    ).rejects.toThrow('invalid pacing deadline');
    expect(f.dispatchTimes).toEqual([Number.MAX_SAFE_INTEGER]);
    expect(f.ports.write).toHaveBeenCalledTimes(1);
  });
});
