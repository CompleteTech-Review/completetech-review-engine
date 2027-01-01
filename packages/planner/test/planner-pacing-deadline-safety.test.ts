import { describe, expect, it, vi } from 'vitest';
import { driveProjectPartialWriteReceipt } from '../src/paced-plan-writes.js';
import type { Readback, ReceiptEvidence } from '../src/partial-write-receipt.js';
import type { DiffEntry } from '../src/plan-object-diff.js';

const binding = { repository: 'repo', session: 'session', version: 1, digest: 'draft' };

const object = (key: DiffEntry['key'], id: string, digest: string): Readback => ({
  key,
  id,
  digest,
});

function recordingFixture(options: {
  now?: number;
  objects?: Readback[];
  earlyBy?: number;
  advanceClock?: boolean;
}) {
  let now = options.now ?? 0;
  const objects = new Map((options.objects ?? []).map((item) => [item.key, item]));
  const waits: number[] = [];
  const storedEvidence: ReceiptEvidence[] = [];
  const clock = {
    now: vi.fn(() => now),
    waitUntil: vi.fn(async (deadline: number) => {
      waits.push(deadline);
      if (options.advanceClock !== false) {
        const target =
          options.earlyBy !== undefined && deadline >= options.earlyBy
            ? deadline - options.earlyBy
            : deadline;
        now = Math.max(now, target);
      }
    }),
  };
  const persistEvidence = vi.fn(async (event: ReceiptEvidence) => {
    storedEvidence.push(event);
  });
  const write = vi.fn(async (entry: DiffEntry) => {
    if (entry.action !== 'no_op') {
      const id = entry.action === 'create' ? `id-${entry.key}` : entry.id;
      objects.set(entry.key, object(entry.key, id, entry.digest));
    }
  });
  const readBack = vi.fn(async (key: DiffEntry['key']) => objects.get(key) ?? null);
  return { clock, persistEvidence, write, readBack, waits, objects, storedEvidence };
}

describe('planner pacing deadline safety', () => {
  it('waits at Number.MAX_SAFE_INTEGER when spacing deadline equals the largest representable integer', async () => {
    const plan: DiffEntry[] = [
      { key: 'label:a', digest: 'a', action: 'create' },
      { key: 'issue:b', digest: 'b', action: 'update', id: '2' },
    ];
    const evidence: ReceiptEvidence[] = [
      { binding, type: 'begin_write', key: 'label:a', atMs: Number.MAX_SAFE_INTEGER - 5 },
      {
        binding,
        type: 'read_back',
        key: 'label:a',
        observation: object('label:a', '1', 'a'),
      },
    ];
    const f = recordingFixture({
      now: Number.MAX_SAFE_INTEGER - 5,
      objects: [object('label:a', '1', 'a'), object('issue:b', '2', 'old')],
    });

    const result = await driveProjectPartialWriteReceipt({
      binding,
      plan,
      evidence,
      ports: f,
      minimumWriteIntervalMs: 5,
      notBeforeMs: 100,
    });

    expect(f.waits).toEqual([Number.MAX_SAFE_INTEGER]);
    expect(f.write).toHaveBeenCalledTimes(1);
    expect(f.write).toHaveBeenCalledWith(plan[1]);
    expect(result.receipt.firstUnresolved).toBeNull();
    expect(result.receipt.verified).toHaveLength(2);
    expect(result.receipt.verified[1]?.startedAtMs).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('keeps notBeforeMs when it is later than a valid spacing deadline', async () => {
    const plan: DiffEntry[] = [
      { key: 'label:a', digest: 'a', action: 'create' },
      { key: 'issue:b', digest: 'b', action: 'update', id: '2' },
    ];
    const evidence: ReceiptEvidence[] = [
      { binding, type: 'begin_write', key: 'label:a', atMs: 10 },
      {
        binding,
        type: 'read_back',
        key: 'label:a',
        observation: object('label:a', '1', 'a'),
      },
    ];
    const f = recordingFixture({
      now: 10,
      objects: [object('label:a', '1', 'a'), object('issue:b', '2', 'old')],
    });

    const result = await driveProjectPartialWriteReceipt({
      binding,
      plan,
      evidence,
      ports: f,
      minimumWriteIntervalMs: 20,
      notBeforeMs: Number.MAX_SAFE_INTEGER,
    });

    expect(f.waits).toEqual([Number.MAX_SAFE_INTEGER]);
    expect(f.write).toHaveBeenCalledTimes(1);
    expect(result.receipt.verified).toHaveLength(2);
    expect(result.receipt.verified[1]?.startedAtMs).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('rejects overflow by one without waiting, persisting begin_write, writing, or replaying verified work', async () => {
    const plan: DiffEntry[] = [
      { key: 'label:a', digest: 'a', action: 'create' },
      { key: 'issue:b', digest: 'b', action: 'update', id: '2' },
    ];
    const evidence: ReceiptEvidence[] = [
      { binding, type: 'begin_write', key: 'label:a', atMs: Number.MAX_SAFE_INTEGER },
      {
        binding,
        type: 'read_back',
        key: 'label:a',
        observation: object('label:a', '1', 'a'),
      },
    ];
    const f = recordingFixture({
      now: Number.MAX_SAFE_INTEGER,
      objects: [object('label:a', '1', 'a'), object('issue:b', '2', 'old')],
    });

    await expect(
      driveProjectPartialWriteReceipt({
        binding,
        plan,
        evidence,
        ports: f,
        minimumWriteIntervalMs: 1,
        notBeforeMs: 0,
      }),
    ).rejects.toThrow('invalid pacing deadline');

    expect(f.waits).toEqual([]);
    expect(f.clock.waitUntil).not.toHaveBeenCalled();
    expect(f.persistEvidence).not.toHaveBeenCalled();
    expect(f.write).not.toHaveBeenCalled();
    expect(f.readBack).not.toHaveBeenCalled();
  });

  it('rejects overflow even when notBeforeMs is a safe integer', async () => {
    const plan: DiffEntry[] = [
      { key: 'label:a', digest: 'a', action: 'create' },
      { key: 'label:b', digest: 'b', action: 'create' },
    ];
    const evidence: ReceiptEvidence[] = [
      { binding, type: 'begin_write', key: 'label:a', atMs: Number.MAX_SAFE_INTEGER - 2 },
      {
        binding,
        type: 'read_back',
        key: 'label:a',
        observation: object('label:a', '1', 'a'),
      },
    ];
    const f = recordingFixture({
      now: Number.MAX_SAFE_INTEGER - 2,
      objects: [object('label:a', '1', 'a')],
    });

    await expect(
      driveProjectPartialWriteReceipt({
        binding,
        plan,
        evidence,
        ports: f,
        minimumWriteIntervalMs: 3,
        notBeforeMs: Number.MAX_SAFE_INTEGER,
      }),
    ).rejects.toThrow('invalid pacing deadline');

    expect(f.waits).toEqual([]);
    expect(f.persistEvidence).not.toHaveBeenCalled();
    expect(f.write).not.toHaveBeenCalled();
    expect(f.readBack).not.toHaveBeenCalled();
  });

  it('allows a zero interval when the latest verified write start is Number.MAX_SAFE_INTEGER', async () => {
    const plan: DiffEntry[] = [
      { key: 'label:a', digest: 'a', action: 'create' },
      { key: 'issue:b', digest: 'b', action: 'update', id: '2' },
    ];
    const evidence: ReceiptEvidence[] = [
      { binding, type: 'begin_write', key: 'label:a', atMs: Number.MAX_SAFE_INTEGER },
      {
        binding,
        type: 'read_back',
        key: 'label:a',
        observation: object('label:a', '1', 'a'),
      },
    ];
    const f = recordingFixture({
      now: Number.MAX_SAFE_INTEGER,
      objects: [object('label:a', '1', 'a'), object('issue:b', '2', 'old')],
    });

    const result = await driveProjectPartialWriteReceipt({
      binding,
      plan,
      evidence,
      ports: f,
      minimumWriteIntervalMs: 0,
      notBeforeMs: 0,
    });

    expect(f.waits).toEqual([Number.MAX_SAFE_INTEGER]);
    expect(f.write).toHaveBeenCalledTimes(1);
    expect(f.write).toHaveBeenCalledWith(plan[1]);
    expect(result.receipt.firstUnresolved).toBeNull();
    expect(result.receipt.verified[1]?.startedAtMs).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('rejects overflow after intervening no-op entries while preserving their successful readbacks', async () => {
    const plan: DiffEntry[] = [
      { key: 'label:a', digest: 'a', action: 'create' },
      { key: 'milestone:b', digest: 'b', action: 'no_op', id: '2' },
      { key: 'issue:c', digest: 'c', action: 'update', id: '3' },
    ];
    const evidence: ReceiptEvidence[] = [
      { binding, type: 'begin_write', key: 'label:a', atMs: Number.MAX_SAFE_INTEGER },
      {
        binding,
        type: 'read_back',
        key: 'label:a',
        observation: object('label:a', '1', 'a'),
      },
    ];
    const f = recordingFixture({
      now: Number.MAX_SAFE_INTEGER,
      objects: [
        object('label:a', '1', 'a'),
        object('milestone:b', '2', 'b'),
        object('issue:c', '3', 'old'),
      ],
    });

    await expect(
      driveProjectPartialWriteReceipt({
        binding,
        plan,
        evidence,
        ports: f,
        minimumWriteIntervalMs: 1,
        notBeforeMs: 0,
      }),
    ).rejects.toThrow('invalid pacing deadline');

    expect(f.readBack).toHaveBeenCalledTimes(1);
    expect(f.readBack).toHaveBeenCalledWith('milestone:b');
    expect(f.storedEvidence).toEqual([
      {
        binding,
        type: 'read_back',
        key: 'milestone:b',
        observation: object('milestone:b', '2', 'b'),
      },
    ]);
    expect(f.waits).toEqual([]);
    expect(f.write).not.toHaveBeenCalled();
  });

  it('validates the spacing deadline after resuming a pending write and preserves the successful readback', async () => {
    const plan: DiffEntry[] = [
      { key: 'label:a', digest: 'a', action: 'create' },
      { key: 'issue:b', digest: 'b', action: 'update', id: '2' },
    ];
    const evidence: ReceiptEvidence[] = [
      { binding, type: 'begin_write', key: 'label:a', atMs: Number.MAX_SAFE_INTEGER },
    ];
    const f = recordingFixture({
      now: Number.MAX_SAFE_INTEGER,
      objects: [object('label:a', '1', 'a'), object('issue:b', '2', 'old')],
    });

    await expect(
      driveProjectPartialWriteReceipt({
        binding,
        plan,
        evidence,
        ports: f,
        minimumWriteIntervalMs: 1,
        notBeforeMs: 0,
      }),
    ).rejects.toThrow('invalid pacing deadline');

    expect(f.readBack).toHaveBeenCalledTimes(1);
    expect(f.readBack).toHaveBeenCalledWith('label:a');
    expect(f.storedEvidence).toEqual([
      {
        binding,
        type: 'read_back',
        key: 'label:a',
        observation: object('label:a', '1', 'a'),
      },
    ]);
    expect(f.waits).toEqual([]);
    expect(f.write).not.toHaveBeenCalled();
  });

  it('rejects an early clock return without persisting begin_write or dispatching the write', async () => {
    const plan: DiffEntry[] = [
      { key: 'label:a', digest: 'a', action: 'create' },
      { key: 'issue:b', digest: 'b', action: 'update', id: '2' },
    ];
    const evidence: ReceiptEvidence[] = [
      { binding, type: 'begin_write', key: 'label:a', atMs: 10 },
      {
        binding,
        type: 'read_back',
        key: 'label:a',
        observation: object('label:a', '1', 'a'),
      },
    ];
    const f = recordingFixture({
      now: 10,
      objects: [object('label:a', '1', 'a'), object('issue:b', '2', 'old')],
      earlyBy: 1,
    });

    await expect(
      driveProjectPartialWriteReceipt({
        binding,
        plan,
        evidence,
        ports: f,
        minimumWriteIntervalMs: 20,
        notBeforeMs: 0,
      }),
    ).rejects.toThrow('clock did not reach write deadline');

    expect(f.waits).toEqual([30]);
    expect(f.clock.now).toHaveBeenCalledTimes(1);
    expect(f.persistEvidence).not.toHaveBeenCalled();
    expect(f.write).not.toHaveBeenCalled();
    expect(f.readBack).not.toHaveBeenCalled();
  });
});
