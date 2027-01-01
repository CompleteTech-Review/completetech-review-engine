import { describe, expect, it, vi } from 'vitest';
import type { SupersededReservationResult, SupersededSettlementRequest } from '@ctr/db';
import {
  createSupersessionSettlement,
  type SupersessionConfirmation,
} from '../src/supersession-settlement.js';
import type { ModelCallRun } from '../src/supersede-model-calls.js';

const original: ModelCallRun = {
  tenantId: 'tenant-a',
  repositoryId: 'repo',
  pullNumber: 41,
  runId: 'run-7',
  headSha: 'sha-old',
};
const otherHead: ModelCallRun = { ...original, headSha: 'sha-new' };
const otherTenant: ModelCallRun = { ...original, tenantId: 'tenant-b' };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

type JournalRow = {
  request: SupersededSettlementRequest;
  reservationId: string;
  settlementId: string;
};

function journalKey(request: SupersededSettlementRequest): string {
  return JSON.stringify([request.tenantId, request.runId, request.headSha]);
}

function makeAdapter(journal: Map<string, JournalRow>, order: string[]) {
  const usage = new Map<string, boolean>();
  const verify = vi.fn(async (binding: ModelCallRun): Promise<SupersessionConfirmation> => {
    order.push(`verify:${binding.tenantId}:${binding.headSha}`);
    return {
      ...binding,
      outcome: 'cancelled',
      stale: true,
      usageComplete:
        usage.get(
          journalKey({
            tenantId: binding.tenantId,
            runId: binding.runId,
            headSha: binding.headSha,
            usageComplete: true,
          }),
        ) ?? false,
    };
  });
  const settle = vi.fn(
    async (request: SupersededSettlementRequest): Promise<SupersededReservationResult[]> => {
      order.push(`settle:${request.tenantId}:${request.headSha}`);
      const key = journalKey(request);
      const existing = journal.get(key);
      if (existing) {
        return [
          {
            reservationId: existing.reservationId,
            status: 'released',
            settlementId: existing.settlementId,
            action: 'already_closed',
          },
        ] satisfies SupersededReservationResult[];
      }
      const row = {
        request: { ...request },
        reservationId: `reservation-${request.tenantId}-${request.headSha}`,
        settlementId: `settlement-${request.tenantId}-${request.headSha}`,
      };
      journal.set(key, row);
      if (request.tenantId === original.tenantId && request.headSha === original.headSha) {
        throw new Error('adapter reply lost after commit');
      }
      return [
        {
          reservationId: row.reservationId,
          status: 'settled',
          settlementId: row.settlementId,
          action: 'settled',
        },
      ];
    },
  );
  return { usage, verify, settle, coordinator: createSupersessionSettlement({ verify, settle }) };
}

describe('settlement after a lost adapter acknowledgement', () => {
  it('drains first, preserves the committed journal row, and reconciles retries across coordinators and scopes', async () => {
    const journal = new Map<string, JournalRow>();
    const order: string[] = [];
    const first = makeAdapter(journal, order);
    first.usage.set(journalKey({ ...original, usageComplete: true }), true);

    const modelReply = deferred<string>();
    const modelCall = first.coordinator.execute(original, async (signal) => {
      expect(signal.aborted).toBe(false);
      return modelReply.promise;
    });
    const supersession = first.coordinator.supersede(original);
    expect(order).toEqual([]);
    expect(first.settle).not.toHaveBeenCalled();

    modelReply.resolve('late model reply');
    await expect(modelCall).resolves.toEqual({ kind: 'discarded' });
    await expect(supersession).resolves.toEqual({ kind: 'pending' });
    expect(order).toEqual([
      `verify:${original.tenantId}:${original.headSha}`,
      `settle:${original.tenantId}:${original.headSha}`,
    ]);
    expect([...journal.values()]).toEqual([
      {
        request: {
          tenantId: original.tenantId,
          runId: original.runId,
          headSha: original.headSha,
          usageComplete: true,
        },
        reservationId: `reservation-${original.tenantId}-${original.headSha}`,
        settlementId: `settlement-${original.tenantId}-${original.headSha}`,
      },
    ]);

    first.usage.set(journalKey({ ...original, usageComplete: true }), false);
    expect(await first.coordinator.retry(original)).toEqual({ kind: 'pending' });
    expect(first.settle).toHaveBeenCalledOnce();

    first.usage.set(journalKey({ ...original, usageComplete: true }), true);
    const concurrent = await Promise.all([
      first.coordinator.retry(original),
      first.coordinator.retry(original),
    ]);
    expect(concurrent).toEqual([
      {
        kind: 'settled',
        reservations: [
          {
            reservationId: `reservation-${original.tenantId}-${original.headSha}`,
            status: 'released',
            settlementId: `settlement-${original.tenantId}-${original.headSha}`,
            action: 'already_closed',
          },
        ],
      },
      {
        kind: 'settled',
        reservations: [
          {
            reservationId: `reservation-${original.tenantId}-${original.headSha}`,
            status: 'released',
            settlementId: `settlement-${original.tenantId}-${original.headSha}`,
            action: 'already_closed',
          },
        ],
      },
    ]);
    expect(first.settle).toHaveBeenCalledTimes(2);
    expect([...journal.keys()]).toEqual([journalKey({ ...original, usageComplete: true })]);

    const restarted = makeAdapter(journal, order);
    restarted.usage.set(journalKey({ ...original, usageComplete: true }), true);
    const restartedCoordinator = createSupersessionSettlement({
      verify: restarted.verify,
      settle: restarted.settle,
    });
    const afterRestart = await restartedCoordinator.supersede(original);
    expect(afterRestart).toEqual(concurrent[0]);
    expect(restarted.verify).toHaveBeenCalledOnce();
    expect(restarted.settle).toHaveBeenCalledOnce();
    expect(restarted.settle).toHaveBeenCalledWith({
      tenantId: original.tenantId,
      runId: original.runId,
      headSha: original.headSha,
      usageComplete: true,
    });

    restarted.usage.set(journalKey({ ...otherHead, usageComplete: true }), true);
    restarted.usage.set(journalKey({ ...otherTenant, usageComplete: true }), true);
    const scopedResults = await Promise.all([
      restarted.coordinator.supersede(otherHead),
      restarted.coordinator.supersede(otherTenant),
    ]);
    expect(scopedResults.map((result) => result.kind)).toEqual(['settled', 'settled']);
    expect(restarted.settle).toHaveBeenCalledTimes(3);
    expect([...journal.keys()]).toEqual([
      journalKey({ ...original, usageComplete: true }),
      journalKey({ ...otherHead, usageComplete: true }),
      journalKey({ ...otherTenant, usageComplete: true }),
    ]);
    expect(new Set([...journal.values()].map((row) => row.settlementId)).size).toBe(3);
    expect(order.slice(-6)).toEqual([
      `verify:${original.tenantId}:${original.headSha}`,
      `settle:${original.tenantId}:${original.headSha}`,
      `verify:${otherHead.tenantId}:${otherHead.headSha}`,
      `verify:${otherTenant.tenantId}:${otherTenant.headSha}`,
      `settle:${otherHead.tenantId}:${otherHead.headSha}`,
      `settle:${otherTenant.tenantId}:${otherTenant.headSha}`,
    ]);
  });
});
