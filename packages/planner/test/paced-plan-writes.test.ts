import { describe, expect, it, vi } from 'vitest';
import { driveProjectPartialWriteReceipt } from '../src/paced-plan-writes.js';
import type { DiffEntry } from '../src/plan-object-diff.js';

const binding = { repository: 'repo', session: 'session', version: 1, digest: 'draft' };
const plan: DiffEntry[] = [
  { key: 'label:a', digest: 'a', action: 'create' },
  { key: 'issue:b', digest: 'b', action: 'update', id: '2' },
  { key: 'milestone:c', digest: 'c', action: 'no_op', id: '3' },
];
const object = (key: DiffEntry['key'], id: string, digest: string) => ({ key, id, digest });

function fixture(options: { now?: number; objects?: ReturnType<typeof object>[] } = {}) {
  let now = options.now ?? 0;
  const objects = new Map((options.objects ?? []).map((item) => [item.key, item]));
  const waits: number[] = [];
  const clock = {
    now: () => now,
    waitUntil: async (deadline: number) => {
      waits.push(deadline);
      now = Math.max(now, deadline);
    },
  };
  const readBack = vi.fn(async (key: DiffEntry['key']) => objects.get(key) ?? null);
  const write = vi.fn(async (entry: DiffEntry) => {
    if (entry.action !== 'no_op') {
      objects.set(
        entry.key,
        object(entry.key, entry.action === 'create' ? '1' : entry.id, entry.digest),
      );
    }
  });
  return { clock, readBack, write, waits, objects };
}

describe('paced plan writes', () => {
  it('writes and reads every entry, including no-ops, with caller pacing', async () => {
    const f = fixture({
      objects: [object('issue:b', '2', 'old'), object('milestone:c', '3', 'c')],
    });
    const result = await driveProjectPartialWriteReceipt({
      binding,
      plan,
      evidence: [],
      ports: f,
      minimumWriteIntervalMs: 20,
      notBeforeMs: 10,
    });
    expect(result.receipt.counts).toEqual({ create: 1, update: 1, no_op: 1 });
    expect(result.receipt.firstUnresolved).toBeNull();
    expect(f.waits).toEqual([10, 30]);
    expect(f.write).toHaveBeenCalledTimes(2);
    expect(f.readBack).toHaveBeenCalledTimes(3);
  });

  it('reconciles a timeout after remote acceptance and does not create twice on restart', async () => {
    const f = fixture();
    f.write.mockImplementationOnce(async (entry) => {
      f.objects.set(entry.key, object(entry.key, '1', entry.digest));
      throw new Error('timeout');
    });
    const first = await driveProjectPartialWriteReceipt({
      binding,
      plan: [plan[0]!],
      evidence: [],
      ports: f,
    });
    expect(first.receipt.verified.map(({ id }) => id)).toEqual(['1']);
    const restarted = await driveProjectPartialWriteReceipt({
      binding,
      plan: [plan[0]!],
      evidence: first.evidence,
      ports: f,
    });
    expect(restarted.receipt.firstUnresolved).toBeNull();
    expect(f.write).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['missing', null],
    ['mismatched digest', object('label:a', '1', 'wrong')],
  ] as const)(
    'stops on %s readback and returns an accurate partial receipt',
    async (_name, observed) => {
      const f = fixture();
      f.readBack.mockResolvedValueOnce(observed);
      const result = await driveProjectPartialWriteReceipt({
        binding,
        plan,
        evidence: [],
        ports: f,
      });
      expect(result.receipt.verified).toHaveLength(0);
      expect(result.receipt.pending.map(({ key }) => key)).toEqual(['label:a']);
      expect(result.receipt.remaining.map(({ key }) => key)).toEqual(['issue:b', 'milestone:c']);
      expect(f.write).toHaveBeenCalledTimes(1);
    },
  );

  it('waits for the delayed attempt deadline before dispatching', async () => {
    const f = fixture({ now: 0, objects: [object('milestone:c', '3', 'c')] });
    const result = await driveProjectPartialWriteReceipt({
      binding,
      plan: [plan[0]!],
      evidence: [],
      ports: f,
      notBeforeMs: 75,
    });
    expect(f.waits).toEqual([75]);
    expect(result.receipt.verified).toHaveLength(1);
  });

  it('reconciles persisted pending evidence before any fresh dispatch', async () => {
    const f = fixture({ objects: [object('label:a', '1', 'a')] });
    const evidence = [{ binding, type: 'begin_write' as const, key: 'label:a' as const, atMs: 4 }];
    const result = await driveProjectPartialWriteReceipt({ binding, plan, evidence, ports: f });
    expect(f.readBack.mock.calls[0]?.[0]).toBe('label:a');
    expect(f.write).toHaveBeenCalledTimes(1);
    expect(result.receipt.counts.create).toBe(1);
  });
});
