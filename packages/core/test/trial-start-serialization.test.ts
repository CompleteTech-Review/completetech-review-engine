import { describe, expect, it } from 'vitest';
import {
  startTrialOnce,
  type TrialStartHistory,
  type TrialStartRecord,
  type TrialStartTransaction,
  type TrialStartTransactionalPort,
} from '../src/trial-start-serialization.js';

const day = 24 * 60 * 60 * 1000;
const start = Date.UTC(2026, 0, 1);
const base = {
  customerId: 'customer',
  productId: 'product',
  installationId: 'install-a',
  requestId: 'request-1',
  planCap: 10,
  usage: 2,
  now: start,
};

class SerializedFake implements TrialStartTransactionalPort {
  private tail: Promise<void> = Promise.resolve();
  readonly records: TrialStartRecord[] = [];
  readonly history: TrialStartHistory = { complete: true, verified: true, trials: [] };

  async transaction<T>(
    scope: { customerId: string; productId: string },
    operation: (transaction: TrialStartTransaction) => Promise<T>,
  ): Promise<T> {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => (release = resolve));
    await previous;
    try {
      return await operation({
        readHistory: async () => ({
          complete: this.history.complete,
          verified: this.history.verified,
          trials: [
            ...this.history.trials,
            ...this.records
              .filter(
                (record) =>
                  record.customerId === scope.customerId && record.productId === scope.productId,
              )
              .map((record) => ({
                customerId: record.customerId,
                productId: record.productId,
                installationId: record.installationId,
                startedAt: record.startedAt,
                cancelledAt: null,
                convertedAt: null,
              })),
          ],
        }),
        findRequest: async (requestId) =>
          this.records.find((record) => record.requestId === requestId),
        recordStart: async (record) => {
          if (this.records.some((existing) => existing.requestId === record.requestId)) {
            throw new Error('Duplicate request identity');
          }
          this.records.push(record);
        },
      });
    } finally {
      release();
    }
  }
}

describe('serialized trial start', () => {
  it('allows only one of two competing installations to start', async () => {
    const port = new SerializedFake();
    const results = await Promise.allSettled([
      startTrialOnce(port, base),
      startTrialOnce(port, { ...base, installationId: 'install-b', requestId: 'request-2' }),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(port.records).toHaveLength(1);
  });

  it('returns original dates after a committed start loses its response', async () => {
    const port = new SerializedFake();
    const lostResponsePort: TrialStartTransactionalPort = {
      transaction: async (scope, operation) => {
        await port.transaction(scope, operation);
        throw new Error('response lost after commit');
      },
    };
    await expect(startTrialOnce(lostResponsePort, base)).rejects.toThrow('response lost');
    expect(await startTrialOnce(port, { ...base, now: start + day })).toEqual({
      status: 'replayed',
      startedAt: start,
      endsAt: start + 14 * day,
    });
    expect(port.records).toHaveLength(1);
  });

  it('replays original dates when the retry clock is behind', async () => {
    const port = new SerializedFake();
    await startTrialOnce(port, { ...base, now: start + 2000 });
    await expect(startTrialOnce(port, { ...base, now: start + 1000 })).resolves.toEqual({
      status: 'replayed',
      startedAt: start + 2000,
      endsAt: start + 2000 + 14 * day,
    });
    expect(port.records).toHaveLength(1);
  });

  it('requires complete verified matching history on replay even with a behind clock', async () => {
    const port = new SerializedFake();
    await startTrialOnce(port, base);
    Object.assign(port.history, { complete: false });
    await expect(startTrialOnce(port, { ...base, now: start - 1 })).rejects.toThrow(
      'complete trial history',
    );
    Object.assign(port.history, { complete: true, verified: false });
    await expect(startTrialOnce(port, { ...base, now: start - 1 })).rejects.toThrow(
      'complete trial history',
    );
    Object.assign(port.history, {
      verified: true,
      trials: [
        {
          customerId: base.customerId,
          productId: base.productId,
          installationId: 'other',
          startedAt: start - day,
          cancelledAt: null,
          convertedAt: null,
        },
      ],
    });
    await expect(startTrialOnce(port, { ...base, now: start - 1 })).rejects.toThrow(
      'Ambiguous trial history',
    );
  });

  it('rejects ambiguous matching history', async () => {
    const port = new SerializedFake();
    Object.assign(port.history, {
      trials: [
        {
          customerId: base.customerId,
          productId: base.productId,
          installationId: 'older-install',
          startedAt: start - day,
          cancelledAt: null,
          convertedAt: null,
        },
        {
          customerId: base.customerId,
          productId: base.productId,
          installationId: 'another-install',
          startedAt: start - 2 * day,
          cancelledAt: null,
          convertedAt: null,
        },
      ],
    });
    await expect(startTrialOnce(port, base)).rejects.toThrow('Ambiguous trial history');
    expect(port.records).toHaveLength(0);
  });

  it('rejects a request identity replayed with conflicting installation details', async () => {
    const port = new SerializedFake();
    await startTrialOnce(port, base);
    await expect(startTrialOnce(port, { ...base, installationId: 'install-b' })).rejects.toThrow(
      'conflicts',
    );
    expect(port.records).toHaveLength(1);
  });

  it('refuses incomplete or unverified history without recording', async () => {
    for (const history of [
      { complete: false, verified: true, trials: [] },
      { complete: true, verified: false, trials: [] },
    ]) {
      const port = new SerializedFake();
      Object.assign(port.history, history);
      await expect(startTrialOnce(port, base)).rejects.toThrow('complete trial history');
      expect(port.records).toHaveLength(0);
    }
  });

  it('does not allow a reinstall to start again after cancellation, conversion or expiry', async () => {
    for (const trial of [
      { cancelledAt: start + day, convertedAt: null, startedAt: start },
      { cancelledAt: null, convertedAt: start + day, startedAt: start },
      { cancelledAt: null, convertedAt: null, startedAt: start },
    ]) {
      const port = new SerializedFake();
      Object.assign(port.history, {
        trials: [
          {
            customerId: base.customerId,
            productId: base.productId,
            installationId: 'old-install',
            ...trial,
          },
        ],
      });
      const now =
        trial.startedAt === start && trial.cancelledAt === null && trial.convertedAt === null
          ? start + 14 * day
          : start + 2 * day;
      await expect(
        startTrialOnce(port, {
          ...base,
          installationId: 'reinstalled',
          requestId: `new-${String(trial.cancelledAt)}-${String(trial.convertedAt)}`,
          now,
        }),
      ).rejects.toThrow('Trial cannot start');
      expect(port.records).toHaveLength(0);
    }
  });

  it('supplies the request identity to the transaction for cross-scope serialization', async () => {
    const port = new SerializedFake();
    const observed: string[] = [];
    const checkingPort: TrialStartTransactionalPort = {
      transaction: (scope, operation) => {
        observed.push(scope.requestId);
        return port.transaction(scope, operation);
      },
    };
    await startTrialOnce(checkingPort, base);
    expect(observed).toEqual([base.requestId]);
  });

  it('rejects request identities reused across scopes, including concurrently', async () => {
    for (const differentScope of [{ customerId: 'other' }, { productId: 'other' }]) {
      const port = new SerializedFake();
      const results = await Promise.allSettled([
        startTrialOnce(port, base),
        startTrialOnce(port, { ...base, ...differentScope }),
      ]);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
      await expect(startTrialOnce(port, { ...base, ...differentScope })).rejects.toThrow(
        'conflicts',
      );
      expect(port.records).toHaveLength(1);
    }
  });

  it('isolates customer and product scopes', async () => {
    const port = new SerializedFake();
    const first = await startTrialOnce(port, base);
    expect(first.endsAt).toBe(start + 14 * day);
    await expect(
      startTrialOnce(port, { ...base, customerId: 'other', requestId: 'request-2' }),
    ).resolves.toMatchObject({
      status: 'started',
    });
    await expect(
      startTrialOnce(port, { ...base, productId: 'other', requestId: 'request-3' }),
    ).resolves.toMatchObject({
      status: 'started',
    });
  });

  it('keeps the existing fourteen-day half-open boundary', async () => {
    const port = new SerializedFake();
    const accepted = await startTrialOnce(port, base);
    expect(accepted.endsAt - accepted.startedAt).toBe(14 * day);
    await expect(
      startTrialOnce(port, { ...base, requestId: 'too-late', now: accepted.endsAt }),
    ).rejects.toThrow('Trial cannot start');
  });
});
