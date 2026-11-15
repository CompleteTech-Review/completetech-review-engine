import { describe, expect, it } from 'vitest';
import {
  createQueueDiagnosticReceiver,
  formatQueueDiagnostic,
  queueDiagnostic,
  sendQueueDiagnostic,
} from './support/queue-diagnostics.mjs';

const operation = { kind: 'operation', phase: 'command-replay', category: 'command-deadline' };
const cleanup = { kind: 'cleanup', phase: 'cleanup', category: 'cleanup-failure' };

describe('queue failure diagnostics', () => {
  it('rejects non-records, unknown fields, accessors and hostile proxies without reading getters', () => {
    const sentinel = 'secret SQL url token child output';
    let read = false;
    const accessor = {
      ...operation,
      get code() {
        read = true;
        throw new Error(sentinel);
      },
    };
    const inherited = Object.assign(Object.create(operation), { category: 'failure' });
    const array = Object.assign([], operation);
    const hostile = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error(sentinel);
        },
      },
    );
    const descriptorHostile = new Proxy(operation, {
      getOwnPropertyDescriptor() {
        throw new Error(sentinel);
      },
    });
    for (const value of [
      array,
      inherited,
      Object.assign(Object.create(null), operation),
      accessor,
      hostile,
      descriptorHostile,
      { ...operation, extra: sentinel },
      { ...operation, [Symbol(sentinel)]: 1 },
      new Error(sentinel),
    ]) {
      expect(formatQueueDiagnostic(value)).toBeUndefined();
    }
    expect(read).toBe(false);
  });

  it('validates optional fields instead of dropping invalid values', () => {
    for (const code of [-1, 256, 0.5, Infinity, NaN, undefined, null, '1']) {
      expect(queueDiagnostic({ ...operation, code })).toBeUndefined();
    }
    for (const code of [0, 255]) expect(queueDiagnostic({ ...operation, code })?.code).toBe(code);
    for (const signal of ['secret', undefined, null]) {
      expect(queueDiagnostic({ ...operation, signal })).toBeUndefined();
    }
    expect(formatQueueDiagnostic({ ...operation, signal: 'SIGKILL' })).toBe(
      'kind=operation phase=command-replay category=command-deadline signal=SIGKILL',
    );
    expect(queueDiagnostic({ ...operation, phase: 'secret' })).toBeUndefined();
    expect(queueDiagnostic({ ...cleanup, phase: 'roundtrip' })).toBeUndefined();
  });

  it('validates envelopes and retains first operation and cleanup independently', () => {
    const receiver = createQueueDiagnosticReceiver();
    receiver.receive({ queueDiagnostic: operation, extra: 'secret' });
    receiver.receive({
      get queueDiagnostic() {
        throw new Error('secret');
      },
    });
    receiver.receive({
      queueDiagnostic: { kind: 'wrapper', phase: 'wrapper', category: 'child-exit' },
    });
    expect(receiver.formatted()).toEqual([]);
    receiver.receive({ queueDiagnostic: cleanup });
    receiver.receive({ queueDiagnostic: operation });
    receiver.receive({ queueDiagnostic: { ...operation, phase: 'roundtrip' } });
    receiver.receive({ queueDiagnostic: { ...cleanup, category: 'failure' } });
    expect(receiver.formatted()).toEqual([
      'kind=operation phase=command-replay category=command-deadline',
      'kind=cleanup phase=cleanup category=cleanup-failure',
    ]);
  });

  it('retains the first of each kind when duplicates arrive before and after the other kind', () => {
    const firstOperation = { ...operation, code: 1 };
    const duplicateOperation = { ...operation, phase: 'roundtrip', code: 2 };
    const firstCleanup = { ...cleanup, code: 3 };
    const duplicateCleanup = { ...cleanup, category: 'failure', code: 4 };
    const expected = [
      'kind=operation phase=command-replay category=command-deadline code=1',
      'kind=cleanup phase=cleanup category=cleanup-failure code=3',
    ];

    for (const sequence of [
      [firstOperation, duplicateOperation, firstCleanup],
      [firstCleanup, duplicateCleanup, firstOperation],
    ]) {
      const receiver = createQueueDiagnosticReceiver();
      for (const diagnostic of sequence) receiver.receive({ queueDiagnostic: diagnostic });
      expect(receiver.formatted()).toEqual(expected);
      receiver.receive({ queueDiagnostic: duplicateOperation });
      receiver.receive({ queueDiagnostic: duplicateCleanup });
      expect(receiver.formatted()).toEqual(expected);
    }
  });

  it('does not throw when IPC send fails', () => {
    expect(() =>
      sendQueueDiagnostic(() => {
        throw new Error('secret');
      }, operation),
    ).not.toThrow();
    expect(() => sendQueueDiagnostic((_message, callback) => callback(), operation)).not.toThrow();
  });
});
