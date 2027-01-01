import { describe, expect, it } from 'vitest';
import { calculateTrialCapacityWindow } from '../src/trial-capacity-window.js';
import {
  startTrialOnce,
  type TrialStartHistory,
  type TrialStartRecord,
  type TrialStartTransaction,
  type TrialStartTransactionalPort,
} from '../src/trial-start-serialization.js';

const day = 24 * 60 * 60 * 1000;
const trialDuration = 14 * day;
const start = Date.UTC(2026, 0, 1);

const base = {
  customerId: 'customer-1',
  productId: 'product-1',
  installationId: 'install-a',
  requestId: 'request-1',
  planCap: 10,
  usage: 6,
  now: start,
};

interface MutableTrial {
  customerId: string;
  productId: string;
  installationId: string;
  startedAt: number;
  cancelledAt: number | null;
  convertedAt: number | null;
}

class MutableHistoryPort implements TrialStartTransactionalPort {
  readonly records: TrialStartRecord[] = [];
  readonly historyBuffer: {
    complete: boolean;
    verified: boolean;
    trials: MutableTrial[];
  } = {
    complete: true,
    verified: true,
    trials: [],
  };

  findRequestOverride?: (requestId: string) => TrialStartRecord | undefined;
  onFindRequest?: (
    requestId: string,
    historyBuffer: { complete: boolean; verified: boolean; trials: MutableTrial[] },
  ) => void;
  recordStartCalls = 0;

  async transaction<T>(
    _scope: { customerId: string; productId: string; requestId: string },
    operation: (transaction: TrialStartTransaction) => Promise<T>,
  ): Promise<T> {
    return operation({
      readHistory: async () => this.historyBuffer as TrialStartHistory,
      findRequest: async (requestId) => {
        this.onFindRequest?.(requestId, this.historyBuffer);
        if (this.findRequestOverride) {
          return this.findRequestOverride(requestId);
        }
        return this.records.find((record) => record.requestId === requestId);
      },
      recordStart: async (record) => {
        this.recordStartCalls += 1;
        this.records.push(record);
        this.historyBuffer.trials.push({
          customerId: record.customerId,
          productId: record.productId,
          installationId: record.installationId,
          startedAt: record.startedAt,
          cancelledAt: null,
          convertedAt: null,
        });
      },
    });
  }
}

describe('trial start receipt consistency', () => {
  it('rejects replay when findRequest returns another request ID with otherwise identical fields', async () => {
    const port = new MutableHistoryPort();
    const accepted = await startTrialOnce(port, base);
    expect(accepted).toEqual({
      status: 'started',
      startedAt: start,
      endsAt: start + trialDuration,
    });

    const otherRecord: TrialStartRecord = {
      customerId: base.customerId,
      productId: base.productId,
      installationId: base.installationId,
      requestId: 'request-other',
      startedAt: accepted.startedAt,
      endsAt: accepted.endsAt,
    };
    port.findRequestOverride = () => otherRecord;

    const writesBefore = port.recordStartCalls;
    await expect(startTrialOnce(port, { ...base, now: start + day })).rejects.toThrow('conflicts');
    expect(port.recordStartCalls).toBe(writesBefore);
    expect(port.records).toHaveLength(1);
  });

  it('rejects replay when findRequest returns a record with conflicting scope fields without writes', async () => {
    for (const conflict of [
      { customerId: 'customer-other' },
      { productId: 'product-other' },
      { installationId: 'install-b' },
    ]) {
      const port = new MutableHistoryPort();
      const accepted = await startTrialOnce(port, base);
      port.findRequestOverride = () => ({
        customerId: base.customerId,
        productId: base.productId,
        installationId: base.installationId,
        requestId: base.requestId,
        startedAt: accepted.startedAt,
        endsAt: accepted.endsAt,
        ...conflict,
      });

      const writesBefore = port.recordStartCalls;
      await expect(startTrialOnce(port, { ...base, now: start + day })).rejects.toThrow(
        'conflicts',
      );
      expect(port.recordStartCalls).toBe(writesBefore);
      expect(port.records).toHaveLength(1);
    }
  });

  it('snapshots verified history before findRequest so post-read mutations cannot alter replay validation', async () => {
    const port = new MutableHistoryPort();
    const accepted = await startTrialOnce(port, base);

    port.onFindRequest = (_requestId, buffer) => {
      buffer.complete = false;
      buffer.verified = false;
      const entry = buffer.trials[0];
      if (entry) {
        entry.installationId = 'mutated-install';
        entry.startedAt = start - 5 * day;
      }
      buffer.trials.length = 0;
    };

    const writesBefore = port.recordStartCalls;
    const replayed = await startTrialOnce(port, { ...base, now: start + day });
    expect(replayed).toEqual({
      status: 'replayed',
      startedAt: accepted.startedAt,
      endsAt: accepted.endsAt,
    });
    expect(port.recordStartCalls).toBe(writesBefore);
    expect(port.records).toHaveLength(1);
  });

  it('rejects replay if the history buffer was invalid when read even if mutated to look valid during findRequest', async () => {
    const port = new MutableHistoryPort();
    const accepted = await startTrialOnce(port, base);
    const savedTrial = port.historyBuffer.trials[0]!;
    port.historyBuffer.trials.length = 0;

    port.onFindRequest = (_requestId, buffer) => {
      buffer.trials.push({ ...savedTrial });
    };

    const writesBefore = port.recordStartCalls;
    await expect(startTrialOnce(port, { ...base, now: start + day })).rejects.toThrow('conflicts');
    expect(port.recordStartCalls).toBe(writesBefore);
    expect(port.records).toHaveLength(1);
    expect(accepted.startedAt).toBe(start);
  });

  it('does not call findRequest or write when history is incomplete or unverified', async () => {
    for (const flags of [
      { complete: false, verified: true },
      { complete: true, verified: false },
    ]) {
      const port = new MutableHistoryPort();
      Object.assign(port.historyBuffer, flags);
      let lookedUp = false;
      port.onFindRequest = () => {
        lookedUp = true;
      };

      await expect(startTrialOnce(port, base)).rejects.toThrow('complete trial history');
      expect(lookedUp).toBe(false);
      expect(port.recordStartCalls).toBe(0);
    }
  });

  it('snapshots verified history before findRequest on a new start when the buffer is mutated during lookup', async () => {
    const port = new MutableHistoryPort();
    port.onFindRequest = (_requestId, buffer) => {
      buffer.complete = false;
      buffer.verified = false;
      buffer.trials.push({
        customerId: base.customerId,
        productId: base.productId,
        installationId: 'mutated-install',
        startedAt: start - day,
        cancelledAt: null,
        convertedAt: null,
      });
    };

    const result = await startTrialOnce(port, base);
    expect(result).toEqual({
      status: 'started',
      startedAt: start,
      endsAt: start + trialDuration,
    });
    expect(port.recordStartCalls).toBe(1);
  });

  it('rejects replay when findRequest returns a record with a mismatched endsAt without writes', async () => {
    const port = new MutableHistoryPort();
    const accepted = await startTrialOnce(port, base);
    port.findRequestOverride = () => ({
      customerId: base.customerId,
      productId: base.productId,
      installationId: base.installationId,
      requestId: base.requestId,
      startedAt: accepted.startedAt,
      endsAt: accepted.endsAt + day,
    });

    const writesBefore = port.recordStartCalls;
    await expect(startTrialOnce(port, { ...base, now: start + day })).rejects.toThrow('conflicts');
    expect(port.recordStartCalls).toBe(writesBefore);
    expect(port.records).toHaveLength(1);
  });

  it('replays exact dates after response loss and does not replenish capacity or extend the interval', async () => {
    const port = new MutableHistoryPort();
    const lostResponsePort: TrialStartTransactionalPort = {
      transaction: async (scope, operation) => {
        await port.transaction(scope, operation);
        throw new Error('response lost after commit');
      },
    };

    await expect(startTrialOnce(lostResponsePort, base)).rejects.toThrow('response lost');
    const beforeReplay = calculateTrialCapacityWindow({
      customerId: base.customerId,
      productId: base.productId,
      installationId: base.installationId,
      history: port.historyBuffer,
      planCap: base.planCap,
      usage: base.usage,
      now: start + day,
    });

    const replayed = await startTrialOnce(port, { ...base, usage: 0, now: start + day });
    expect(replayed).toEqual({
      status: 'replayed',
      startedAt: start,
      endsAt: start + trialDuration,
    });
    expect(port.recordStartCalls).toBe(1);

    const afterReplay = calculateTrialCapacityWindow({
      customerId: base.customerId,
      productId: base.productId,
      installationId: base.installationId,
      history: port.historyBuffer,
      planCap: base.planCap,
      usage: base.usage,
      now: start + day,
    });
    expect(afterReplay).toEqual(beforeReplay);
    expect(afterReplay).toEqual({
      status: 'active',
      eligible: false,
      remaining: base.planCap - base.usage,
      endsAt: start + trialDuration,
    });
  });

  it('replays exact original dates after exhaustion, expiry, cancellation and conversion without replenishing capacity', async () => {
    const scenarios = [
      {
        name: 'exhausted',
        cancelledAt: null,
        convertedAt: null,
        usage: base.planCap,
        now: start + 2 * day,
        expectedStatus: 'exhausted' as const,
        expectedEndsAt: start + trialDuration,
      },
      {
        name: 'expired',
        cancelledAt: null,
        convertedAt: null,
        usage: 0,
        now: start + trialDuration,
        expectedStatus: 'expired' as const,
        expectedEndsAt: start + trialDuration,
      },
      {
        name: 'cancelled',
        cancelledAt: start + 3 * day,
        convertedAt: null,
        usage: 0,
        now: start + 4 * day,
        expectedStatus: 'cancelled' as const,
        expectedEndsAt: start + 3 * day,
      },
      {
        name: 'converted',
        cancelledAt: null,
        convertedAt: start + 5 * day,
        usage: 0,
        now: start + 6 * day,
        expectedStatus: 'converted' as const,
        expectedEndsAt: start + 5 * day,
      },
    ];

    for (const scenario of scenarios) {
      const port = new MutableHistoryPort();
      await startTrialOnce(port, base);
      const entry = port.historyBuffer.trials[0]!;
      entry.cancelledAt = scenario.cancelledAt;
      entry.convertedAt = scenario.convertedAt;

      const beforeReplay = calculateTrialCapacityWindow({
        customerId: base.customerId,
        productId: base.productId,
        installationId: base.installationId,
        history: port.historyBuffer,
        planCap: base.planCap,
        usage: scenario.usage,
        now: scenario.now,
      });

      const replayed = await startTrialOnce(port, {
        ...base,
        usage: scenario.usage,
        now: scenario.now,
      });
      expect(replayed, scenario.name).toEqual({
        status: 'replayed',
        startedAt: start,
        endsAt: start + trialDuration,
      });
      expect(port.recordStartCalls, scenario.name).toBe(1);

      const afterReplay = calculateTrialCapacityWindow({
        customerId: base.customerId,
        productId: base.productId,
        installationId: base.installationId,
        history: port.historyBuffer,
        planCap: base.planCap,
        usage: scenario.usage,
        now: scenario.now,
      });
      expect(afterReplay, scenario.name).toEqual(beforeReplay);
      expect(afterReplay, scenario.name).toEqual({
        status: scenario.expectedStatus,
        eligible: false,
        remaining: 0,
        endsAt: scenario.expectedEndsAt,
      });
    }
  });
});
