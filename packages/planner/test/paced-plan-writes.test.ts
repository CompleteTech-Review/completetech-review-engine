import { describe, expect, it, vi } from 'vitest';
import { driveProjectPartialWriteReceipt } from '../src/paced-plan-writes.js';
import type { ReceiptEvidence } from '../src/partial-write-receipt.js';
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
  const storedEvidence: ReceiptEvidence[] = [];
  const clock = {
    now: () => now,
    waitUntil: async (deadline: number) => {
      waits.push(deadline);
      now = Math.max(now, deadline);
    },
  };
  const readBack = vi.fn(async (key: DiffEntry['key']) => objects.get(key) ?? null);
  const persistEvidence = vi.fn(async (item: ReceiptEvidence) => {
    storedEvidence.push(item);
  });
  const write = vi.fn(async (entry: DiffEntry) => {
    if (entry.action !== 'no_op') {
      objects.set(
        entry.key,
        object(entry.key, entry.action === 'create' ? '1' : entry.id, entry.digest),
      );
    }
  });
  return {
    clock,
    setNow: (value: number) => {
      now = value;
    },
    persistEvidence,
    readBack,
    write,
    waits,
    objects,
    storedEvidence,
  };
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
    expect(f.storedEvidence).toEqual(result.evidence);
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

  it('persists begin_write before dispatch so a restart can reconcile an abandoned write', async () => {
    const f = fixture();
    let signalWriteStarted!: () => void;
    let releaseWrite!: () => void;
    const writeStarted = new Promise<void>((resolve) => {
      signalWriteStarted = resolve;
    });
    const writeGate = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    f.write.mockImplementationOnce(async (entry) => {
      expect(f.storedEvidence).toHaveLength(1);
      f.objects.set(entry.key, object(entry.key, '1', entry.digest));
      signalWriteStarted();
      await writeGate;
    });

    const abandonedRun = driveProjectPartialWriteReceipt({
      binding,
      plan: [plan[0]!],
      evidence: [],
      ports: f,
    });
    await writeStarted;
    expect(f.persistEvidence).toHaveBeenCalledTimes(1);
    const restarted = await driveProjectPartialWriteReceipt({
      binding,
      plan: [plan[0]!],
      evidence: [...f.storedEvidence],
      ports: f,
    });
    expect(restarted.receipt.firstUnresolved).toBeNull();
    expect(f.write).toHaveBeenCalledTimes(1);
    releaseWrite();
    await abandonedRun;
  });

  it('restarts from the durable verified prefix after a crash at the second write start', async () => {
    const f = fixture();
    const twoCreates: DiffEntry[] = [plan[0]!, { key: 'label:b', digest: 'b', action: 'create' }];
    f.persistEvidence.mockImplementation(async (item) => {
      f.storedEvidence.push(item);
      if (item.type === 'begin_write' && item.key === 'label:b') throw new Error('crash');
    });
    await expect(
      driveProjectPartialWriteReceipt({ binding, plan: twoCreates, evidence: [], ports: f }),
    ).rejects.toThrow('crash');
    expect(f.storedEvidence.map((item) => item.type)).toEqual([
      'begin_write',
      'read_back',
      'begin_write',
    ]);
    f.persistEvidence.mockImplementation(async (item) => {
      f.storedEvidence.push(item);
    });
    const pending = await driveProjectPartialWriteReceipt({
      binding,
      plan: twoCreates,
      evidence: [...f.storedEvidence],
      ports: f,
    });
    expect(pending.receipt.pending.map(({ key }) => key)).toEqual(['label:b']);
    expect(f.write).toHaveBeenCalledTimes(1);
    f.objects.set('label:b', object('label:b', '2', 'b'));
    const restarted = await driveProjectPartialWriteReceipt({
      binding,
      plan: twoCreates,
      evidence: [...f.storedEvidence],
      ports: f,
    });
    expect(restarted.receipt.firstUnresolved).toBeNull();
    expect(restarted.receipt.counts.create).toBe(2);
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
      expect(f.storedEvidence).toEqual(result.evidence);
    },
  );

  it('stops before the next write if readback persistence fails', async () => {
    const f = fixture();
    f.persistEvidence.mockImplementation(async (item) => {
      if (item.type === 'read_back') throw new Error('storage unavailable');
      f.storedEvidence.push(item);
    });
    await expect(
      driveProjectPartialWriteReceipt({ binding, plan, evidence: [], ports: f }),
    ).rejects.toThrow('storage unavailable');
    expect(f.write).toHaveBeenCalledTimes(1);
    expect(f.storedEvidence.map((item) => item.type)).toEqual(['begin_write']);
  });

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

  it('rechecks a caller deadline extended while the clock is waiting', async () => {
    const f = fixture();
    const deadlines = [50, 100, 100];
    const deadlineSource = vi.fn(() => deadlines.shift()!);
    f.clock.waitUntil = async (deadline) => {
      f.waits.push(deadline);
      f.setNow(Math.max(f.clock.now(), deadline));
    };
    const result = await driveProjectPartialWriteReceipt({
      binding,
      plan: [plan[0]!],
      evidence: [],
      ports: f,
      minimumWriteIntervalMs: 20,
      notBeforeMs: 10,
      writeDeadlineMs: deadlineSource,
    });
    expect(f.waits).toEqual([50, 100]);
    expect(deadlineSource).toHaveBeenCalledTimes(3);
    expect(f.storedEvidence[0]).toMatchObject({ type: 'begin_write', atMs: 100 });
    expect(result.receipt.verified).toHaveLength(1);
  });

  it('does not consult configured pacing deadlines while reconciling a pending write', async () => {
    const f = fixture({ objects: [object('label:a', '1', 'a')] });
    const deadlineSource = vi.fn(() => {
      throw new Error('deadline source should not run');
    });
    const result = await driveProjectPartialWriteReceipt({
      binding,
      plan: [plan[0]!],
      evidence: [{ binding, type: 'begin_write', key: 'label:a', atMs: 3 }],
      ports: f,
      writeDeadlineMs: deadlineSource,
    });
    expect(result.receipt.firstUnresolved).toBeNull();
    expect(deadlineSource).not.toHaveBeenCalled();
    expect(f.write).not.toHaveBeenCalled();
    expect(f.waits).toEqual([]);
  });

  it('rejects an unsafe sum of the previous write time and minimum interval', async () => {
    const f = fixture();
    const evidence: ReceiptEvidence[] = [
      { binding, type: 'begin_write', key: 'label:a', atMs: Number.MAX_SAFE_INTEGER },
      { binding, type: 'read_back', key: 'label:a', observation: object('label:a', '1', 'a') },
    ];
    await expect(
      driveProjectPartialWriteReceipt({
        binding,
        plan: [plan[0]!, plan[1]!],
        evidence,
        ports: f,
        minimumWriteIntervalMs: 1,
      }),
    ).rejects.toThrow('invalid pacing deadline');
    expect(f.write).not.toHaveBeenCalled();
    expect(f.storedEvidence).toHaveLength(0);
  });

  it('fails without persisting begin_write when configured deadline extensions are exhausted', async () => {
    const f = fixture();
    let deadline = 10;
    f.clock.waitUntil = async (target) => {
      f.waits.push(target);
      deadline = target + 1;
      f.setNow(target);
    };
    await expect(
      driveProjectPartialWriteReceipt({
        binding,
        plan: [plan[0]!],
        evidence: [],
        ports: f,
        writeDeadlineMs: () => deadline,
      }),
    ).rejects.toThrow('write deadline kept extending');
    expect(f.write).not.toHaveBeenCalled();
    expect(f.storedEvidence).toHaveLength(0);
    expect(f.waits).toHaveLength(9);
  });

  it('fails safely when a configured deadline is unavailable or the clock is invalid', async () => {
    const unavailable = fixture();
    await expect(
      driveProjectPartialWriteReceipt({
        binding,
        plan: [plan[0]!],
        evidence: [],
        ports: unavailable,
        writeDeadlineMs: () => null,
      }),
    ).rejects.toThrow('configured write deadline unavailable');
    expect(unavailable.waits).toEqual([]);
    expect(unavailable.write).not.toHaveBeenCalled();
    expect(unavailable.storedEvidence).toHaveLength(0);

    const invalidClock = fixture();
    vi.spyOn(invalidClock.clock, 'now').mockReturnValue(Number.NaN);
    await expect(
      driveProjectPartialWriteReceipt({
        binding,
        plan: [plan[0]!],
        evidence: [],
        ports: invalidClock,
      }),
    ).rejects.toThrow('clock did not reach write deadline');
    expect(invalidClock.write).not.toHaveBeenCalled();
    expect(invalidClock.storedEvidence).toHaveLength(0);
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
