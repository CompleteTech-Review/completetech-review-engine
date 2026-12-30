import { describe, expect, it, vi } from 'vitest';
import { driveProjectPartialWriteReceipt } from '../src/paced-plan-writes.js';
import type { Readback, ReceiptBinding, ReceiptEvidence } from '../src/partial-write-receipt.js';
import type { DiffEntry, ObjectKey } from '../src/plan-object-diff.js';

function makeObject(key: ObjectKey, id: string, digest: string): Readback {
  return { key, id, digest };
}

function makeFixture(options: { now?: number; objects?: Readback[] } = {}) {
  let now = options.now ?? 0;
  const objects = new Map((options.objects ?? []).map((item) => [item.key, { ...item }]));
  const waits: number[] = [];
  const storedEvidence: ReceiptEvidence[] = [];
  const writeSnapshots: DiffEntry[] = [];
  const retainedPersisted: ReceiptEvidence[] = [];
  const retainedWrites: DiffEntry[] = [];
  const retainedReadbacks: Readback[] = [];

  const clock = {
    now: () => now,
    waitUntil: async (deadline: number) => {
      waits.push(deadline);
      now = Math.max(now, deadline);
    },
  };

  const persistEvidence = vi.fn(async (item: ReceiptEvidence) => {
    retainedPersisted.push(item);
    storedEvidence.push(structuredClone(item));
  });

  const write = vi.fn(async (entry: DiffEntry) => {
    retainedWrites.push(entry);
    writeSnapshots.push(structuredClone(entry));
    if (entry.action !== 'no_op') {
      objects.set(
        entry.key,
        makeObject(entry.key, entry.action === 'create' ? '1' : entry.id, entry.digest),
      );
    }
  });

  const readBack = vi.fn(async (key: ObjectKey) => {
    const found = objects.get(key);
    if (!found) return null;
    const copy = { ...found };
    retainedReadbacks.push(copy);
    return copy;
  });

  return {
    clock,
    persistEvidence,
    write,
    readBack,
    waits,
    objects,
    storedEvidence,
    writeSnapshots,
    retainedPersisted,
    retainedWrites,
    retainedReadbacks,
  };
}

describe('paced write input isolation', () => {
  it('ignores mutations to binding, plan array, later entry, and prior evidence after pausing the clock', async () => {
    const binding: ReceiptBinding = {
      repository: 'org/repo',
      session: 'session-1',
      version: 1,
      digest: 'draft-digest',
    };
    const laterEntry: { key: ObjectKey; digest: string; action: 'update'; id: string } = {
      key: 'issue:b',
      digest: 'digest-b',
      action: 'update',
      id: '2',
    };
    const noOpEntry: DiffEntry & { id: string } = {
      key: 'milestone:c',
      digest: 'digest-c',
      action: 'no_op',
      id: '3',
    };
    const plan: DiffEntry[] = [
      { key: 'label:a', digest: 'digest-a', action: 'create' },
      laterEntry,
      noOpEntry,
    ];
    const priorEvidence: ReceiptEvidence[] = [
      {
        binding: { ...binding },
        type: 'begin_write',
        key: 'label:a',
        atMs: 10,
      },
      {
        binding: { ...binding },
        type: 'read_back',
        key: 'label:a',
        observation: makeObject('label:a', '1', 'digest-a'),
      },
    ];

    const f = makeFixture({
      now: 10,
      objects: [
        makeObject('label:a', '1', 'digest-a'),
        makeObject('issue:b', '2', 'old-b'),
        makeObject('milestone:c', '3', 'digest-c'),
      ],
    });

    let clockPaused!: () => void;
    let releaseClock!: () => void;
    const paused = new Promise<void>((resolve) => {
      clockPaused = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      releaseClock = resolve;
    });

    let now = 10;
    f.clock.now = () => now;
    f.clock.waitUntil = async (deadline: number) => {
      f.waits.push(deadline);
      clockPaused();
      await gate;
      now = Math.max(now, deadline);
    };

    const run = driveProjectPartialWriteReceipt({
      binding,
      plan,
      evidence: priorEvidence,
      ports: f,
      minimumWriteIntervalMs: 25,
      notBeforeMs: 15,
    });

    await paused;

    // Mutate caller-owned binding, plan array, entry fields, and prior evidence while paused.
    (
      binding as { repository: string; session: string; version: number; digest: string }
    ).repository = 'org/other';
    (binding as { session: string }).session = 'hijacked-session';
    (binding as { version: number }).version = 99;
    (binding as { digest: string }).digest = 'hijacked-digest';
    laterEntry.key = 'issue:hijacked';
    laterEntry.digest = 'hijacked-digest-b';
    laterEntry.id = '999';
    plan[1] = { key: 'label:replaced', digest: 'replaced', action: 'create' };
    plan.pop();
    const priorObs = (priorEvidence[1] as Extract<ReceiptEvidence, { type: 'read_back' }>)
      .observation!;
    (priorObs as { key: ObjectKey; id: string; digest: string }).id = 'mutated-id';
    (priorObs as { digest: string }).digest = 'mutated-digest';
    priorEvidence.length = 0;

    releaseClock();
    const result = await run;

    expect(f.waits).toEqual([35]);
    expect(f.write).toHaveBeenCalledTimes(1);
    expect(f.writeSnapshots).toEqual([
      { key: 'issue:b', digest: 'digest-b', action: 'update', id: '2' },
    ]);
    expect(result.receipt.binding).toEqual({
      repository: 'org/repo',
      session: 'session-1',
      version: 1,
      digest: 'draft-digest',
    });
    expect(result.receipt.verified.map(({ key, id, digest }) => ({ key, id, digest }))).toEqual([
      { key: 'label:a', id: '1', digest: 'digest-a' },
      { key: 'issue:b', id: '2', digest: 'digest-b' },
      { key: 'milestone:c', id: '3', digest: 'digest-c' },
    ]);
    expect(result.receipt.counts).toEqual({ create: 1, update: 1, no_op: 1 });
    expect(result.receipt.firstUnresolved).toBeNull();
    expect(result.stoppedBecause).toBeNull();
  });

  it('isolates retained callback objects from persistEvidence, write, and readBack across waits', async () => {
    const binding: ReceiptBinding = {
      repository: 'org/repo',
      session: 'session-2',
      version: 2,
      digest: 'draft-2',
    };
    const plan: DiffEntry[] = [
      { key: 'label:first', digest: 'd1', action: 'create' },
      { key: 'issue:second', digest: 'd2', action: 'update', id: '2' },
    ];
    const f = makeFixture({
      objects: [makeObject('issue:second', '2', 'old-2')],
    });

    f.persistEvidence.mockImplementation(async (item: ReceiptEvidence) => {
      f.retainedPersisted.push(item);
      f.storedEvidence.push(structuredClone(item));
      // Mutate the object handed to persistEvidence immediately after storing.
      (item.binding as { repository: string }).repository = 'org/mutated';
      (item as { key: ObjectKey }).key = 'label:mutated';
      if (item.type === 'begin_write') {
        (item as { atMs: number }).atMs = 99999;
      } else if (item.observation) {
        (item.observation as { id: string }).id = 'mutated-obs-id';
        (item.observation as { digest: string }).digest = 'mutated-obs-digest';
      }
      // Also mutate previously retained objects from earlier persistence waits.
      for (const prev of f.retainedWrites) {
        (prev as { key: ObjectKey }).key = 'label:mutated-write';
        (prev as { digest: string }).digest = 'mutated-write-digest';
      }
      for (const prev of f.retainedReadbacks) {
        (prev as { id: string }).id = 'mutated-readback-id';
        (prev as { digest: string }).digest = 'mutated-readback-digest';
      }
    });

    f.write.mockImplementation(async (entry: DiffEntry) => {
      f.retainedWrites.push(entry);
      f.writeSnapshots.push(structuredClone(entry));
      f.objects.set(
        entry.key,
        makeObject(entry.key, entry.action === 'create' ? '1' : entry.id, entry.digest),
      );
      // Mutate the entry handed to write after recording the remote effect.
      (entry as { key: ObjectKey }).key = 'label:redirected';
      (entry as { digest: string }).digest = 'redirected-digest';
      if (entry.action !== 'create') {
        (entry as { id: string }).id = 'redirected-id';
      }
    });

    f.readBack.mockImplementation(async (key: ObjectKey) => {
      const found = f.objects.get(key);
      if (!found) return null;
      const copy = { ...found };
      f.retainedReadbacks.push(copy);
      return copy;
    });

    const result = await driveProjectPartialWriteReceipt({
      binding,
      plan,
      evidence: [],
      ports: f,
      minimumWriteIntervalMs: 20,
      notBeforeMs: 10,
    });

    expect(f.waits).toEqual([10, 30]);
    expect(f.write).toHaveBeenCalledTimes(2);
    expect(f.writeSnapshots).toEqual([
      { key: 'label:first', digest: 'd1', action: 'create' },
      { key: 'issue:second', digest: 'd2', action: 'update', id: '2' },
    ]);
    expect(result.receipt.binding).toEqual({
      repository: 'org/repo',
      session: 'session-2',
      version: 2,
      digest: 'draft-2',
    });
    expect(result.receipt.verified.map(({ key, id, digest }) => ({ key, id, digest }))).toEqual([
      { key: 'label:first', id: '1', digest: 'd1' },
      { key: 'issue:second', id: '2', digest: 'd2' },
    ]);
    expect(result.receipt.counts).toEqual({ create: 1, update: 1, no_op: 0 });
    expect(result.receipt.firstUnresolved).toBeNull();
    expect(result.stoppedBecause).toBeNull();
    expect(f.storedEvidence).toEqual(result.evidence);
  });

  it('restarts cleanly from pending evidence even if caller mutates input binding and pending evidence', async () => {
    const binding: ReceiptBinding = {
      repository: 'org/repo',
      session: 'session-3',
      version: 1,
      digest: 'draft-3',
    };
    const pendingEvent: ReceiptEvidence = {
      binding: { ...binding },
      type: 'begin_write',
      key: 'label:pending',
      atMs: 5,
    };
    const plan: DiffEntry[] = [
      { key: 'label:pending', digest: 'dp', action: 'create' },
      { key: 'issue:next', digest: 'dn', action: 'update', id: '20' },
    ];
    const f = makeFixture({
      now: 5,
      objects: [makeObject('label:pending', '10', 'dp'), makeObject('issue:next', '20', 'old-dn')],
    });

    let waitResolve!: () => void;
    let waitStarted!: () => void;
    const onWait = new Promise<void>((resolve) => {
      waitStarted = resolve;
    });
    const waitGate = new Promise<void>((resolve) => {
      waitResolve = resolve;
    });
    let now = 5;
    f.clock.now = () => now;
    f.clock.waitUntil = async (deadline: number) => {
      f.waits.push(deadline);
      waitStarted();
      await waitGate;
      now = Math.max(now, deadline);
    };

    const run = driveProjectPartialWriteReceipt({
      binding,
      plan,
      evidence: [pendingEvent],
      ports: f,
      minimumWriteIntervalMs: 30,
      notBeforeMs: 0,
    });

    await onWait;

    // Mutate pending evidence and binding before the second write completes.
    (pendingEvent.binding as { digest: string }).digest = 'corrupted-binding';
    (pendingEvent as { atMs: number }).atMs = 1;
    (binding as { digest: string }).digest = 'corrupted-draft';
    (plan[1] as { key: ObjectKey }).key = 'issue:corrupted';

    waitResolve();
    const result = await run;

    expect(f.readBack).toHaveBeenCalledTimes(2);
    expect(f.readBack.mock.calls[0]?.[0]).toBe('label:pending');
    expect(f.readBack.mock.calls[1]?.[0]).toBe('issue:next');
    expect(f.write).toHaveBeenCalledTimes(1);
    expect(f.waits).toEqual([35]);
    expect(result.receipt.counts).toEqual({ create: 1, update: 1, no_op: 0 });
    expect(
      result.receipt.verified.map(({ key, id, digest, startedAtMs }) => ({
        key,
        id,
        digest,
        startedAtMs,
      })),
    ).toEqual([
      { key: 'label:pending', id: '10', digest: 'dp', startedAtMs: 5 },
      { key: 'issue:next', id: '20', digest: 'dn', startedAtMs: 35 },
    ]);
    expect(result.receipt.firstUnresolved).toBeNull();
  });

  it('preserves readback failure behavior when readBack throws or returns mismatched observation', async () => {
    const binding: ReceiptBinding = {
      repository: 'org/repo',
      session: 'session-4',
      version: 1,
      digest: 'draft-4',
    };
    const plan: DiffEntry[] = [
      { key: 'label:a', digest: 'da', action: 'create' },
      { key: 'milestone:b', digest: 'db', action: 'no_op', id: '2' },
    ];

    const unavailableFixture = makeFixture();
    unavailableFixture.readBack.mockRejectedValueOnce(new Error('network down'));
    const unavailable = await driveProjectPartialWriteReceipt({
      binding,
      plan,
      evidence: [],
      ports: unavailableFixture,
    });
    expect(unavailable.stoppedBecause).toBe('readback_unavailable');
    expect(unavailable.receipt.verified).toHaveLength(0);
    expect(unavailable.receipt.pending.map(({ key }) => key)).toEqual(['label:a']);
    expect(unavailable.receipt.remaining.map(({ key }) => key)).toEqual(['milestone:b']);
    expect(unavailableFixture.write).toHaveBeenCalledTimes(1);

    const mismatchFixture = makeFixture({
      objects: [makeObject('label:a', '1', 'da'), makeObject('milestone:b', '2', 'wrong')],
    });
    const mismatch = await driveProjectPartialWriteReceipt({
      binding,
      plan,
      evidence: [],
      ports: mismatchFixture,
    });
    expect(mismatch.stoppedBecause).toBe('readback_mismatch');
    expect(mismatch.receipt.verified.map(({ key }) => key)).toEqual(['label:a']);
    expect(mismatch.receipt.remaining.map(({ key }) => key)).toEqual(['milestone:b']);
    expect(mismatchFixture.write).toHaveBeenCalledTimes(1);
  });
});
