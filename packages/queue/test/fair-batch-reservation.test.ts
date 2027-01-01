import { describe, expect, it } from 'vitest';
import { planFairDispatchBatch } from '../src/dispatch-batch.js';
import type { FairDispatchJob } from '../src/fair-dispatch.js';
import { FairBatchCoordinator } from '../src/fair-batch-reservation.js';

const job = (
  id: string,
  tenantId: string,
  endpointId = 'primary',
  priority = 0,
): FairDispatchJob => ({
  id,
  tenantId,
  endpointId,
  priority,
});

const makeLimits = (global: number, endpoints: readonly [string, number][]) => ({
  global,
  endpoints: new Map(endpoints),
});

describe('fair batch reservation coordinator', () => {
  it('rejects invalid capacity limits and initial cursor without throwing later', () => {
    expect(() => new FairBatchCoordinator(makeLimits(-1, [['primary', 1]]))).toThrow(
      'Invalid dispatch capacity',
    );
    expect(() => new FairBatchCoordinator(makeLimits(1, [['', 1]]))).toThrow(
      'Invalid dispatch capacity',
    );
    expect(() => new FairBatchCoordinator(makeLimits(1, [['primary', NaN]]))).toThrow(
      'Invalid dispatch capacity',
    );
    expect(() => new FairBatchCoordinator(makeLimits(1, [['primary', 1]]), '')).toThrow(
      'Invalid dispatch cursor',
    );
  });

  it('snapshots limits defensively and keeps priority, tie, and cursor rules from planFairDispatchBatch', async () => {
    const endpointLimits = new Map([['primary', 2]]);
    const coordinator = new FairBatchCoordinator({ global: 3, endpoints: endpointLimits }, 'b');
    endpointLimits.set('primary', 99);

    const jobs = [
      job('a-low', 'a', 'primary', 1),
      job('a-hi-first', 'a', 'primary', 5),
      job('a-hi-second', 'a', 'primary', 5),
      job('b-only', 'b', 'primary', 10),
    ];

    const result = await coordinator.acquireBatch(jobs, { maxJobs: 3 });
    const expected = planFairDispatchBatch(jobs, result.capacityBefore, {
      cursor: result.cursorBefore,
      maxJobs: 3,
    });

    expect(result.reservations.map((entry) => entry.job)).toEqual(expected.jobs);
    expect(result.reservations.map((entry) => entry.job.id)).toEqual(['a-hi-first', 'b-only']);
    expect(result.capacityAfter).toEqual(expected.remainingCapacity);
    expect(result.cursor).toBe(expected.cursor);
    expect(coordinator.currentCursor()).toBe('b');

    // Mutating the returned capacity snapshot must not change internal coordinator state.
    result.capacityAfter.global.inFlight = 0;
    result.capacityAfter.endpoints.get('primary')!.inFlight = 0;
    expect(coordinator.capacity()).toEqual({
      global: { inFlight: 2, limit: 3 },
      endpoints: new Map([['primary', { inFlight: 2, limit: 2 }]]),
    });
  });

  it('serializes concurrent batch requests against live reservations without over-subscribing', async () => {
    const coordinator = new FairBatchCoordinator(
      makeLimits(4, [
        ['primary', 3],
        ['burst', 1],
      ]),
    );

    const requestA = [
      job('a1', 'alpha', 'primary', 1),
      job('a2', 'alpha', 'burst', 2),
      job('a3', 'alpha', 'primary', 0),
    ];
    const requestB = [
      job('b1', 'beta', 'primary', 3),
      job('b2', 'beta', 'burst', 3),
      job('b3', 'beta', 'primary', 1),
    ];
    const requestC = [job('c1', 'gamma', 'primary', 2), job('c2', 'gamma', 'burst', 2)];

    const results = await Promise.all([
      coordinator.acquireBatch(requestA, { maxJobs: 2 }),
      coordinator.acquireBatch(requestB, { maxJobs: 2 }),
      coordinator.acquireBatch(requestC, { maxJobs: 2 }),
    ]);

    const inputs = [requestA, requestB, requestC];
    const allSelectedIds: string[] = [];
    for (let i = 0; i < results.length; i++) {
      const result = results[i]!;
      const expected = planFairDispatchBatch(inputs[i]!, result.capacityBefore, {
        cursor: result.cursorBefore,
        maxJobs: 2,
      });
      expect(result.reservations.map((entry) => entry.job)).toEqual(expected.jobs);
      expect(result.capacityAfter).toEqual(expected.remainingCapacity);
      expect(result.cursor).toBe(expected.cursor);
      allSelectedIds.push(...result.reservations.map((entry) => entry.job.id));
    }

    expect(new Set(allSelectedIds).size).toBe(allSelectedIds.length);
    const snapshot = coordinator.capacity();
    expect(snapshot.global.inFlight).toBeLessThanOrEqual(4);
    expect(snapshot.endpoints.get('primary')!.inFlight).toBeLessThanOrEqual(3);
    expect(snapshot.endpoints.get('burst')!.inFlight).toBeLessThanOrEqual(1);
    expect(snapshot.global.inFlight).toBe(allSelectedIds.length);
  });

  it('rejects duplicate active IDs and in-batch duplicates with zero side effects and without poisoning the queue', async () => {
    const coordinator = new FairBatchCoordinator(makeLimits(3, [['primary', 3]]));

    const initial = await coordinator.acquireBatch([job('j1', 'alpha')], { maxJobs: 1 });
    const cursorBeforeFailure = coordinator.currentCursor();
    const capacityBeforeFailure = coordinator.capacity();

    // Even when j1 would not fit in maxJobs: 1, offering an active ID is rejected cleanly.
    const dupActivePromise = coordinator.acquireBatch([job('j2', 'beta'), job('j1', 'alpha')], {
      maxJobs: 1,
    });
    const dupBatchPromise = coordinator.acquireBatch([job('j3', 'gamma'), job('j3', 'delta')], {
      maxJobs: 2,
    });
    const recoveryPromise = coordinator.acquireBatch([job('j4', 'beta')], { maxJobs: 1 });

    await expect(dupActivePromise).rejects.toThrow('Duplicate active dispatch job ID');
    await expect(dupBatchPromise).rejects.toThrow('Duplicate dispatch job ID');
    const recovery = await recoveryPromise;

    expect(recovery.capacityBefore).toEqual(capacityBeforeFailure);
    expect(recovery.cursorBefore).toBe(cursorBeforeFailure);
    expect(recovery.reservations.map((entry) => entry.job.id)).toEqual(['j4']);
    expect(initial.reservations[0]!.released).toBe(false);
    expect(coordinator.capacity().global.inFlight).toBe(2);
  });

  it('preserves cursor when no capacity is available and does not update cursor on empty acquisition', async () => {
    const coordinator = new FairBatchCoordinator(makeLimits(1, [['primary', 1]]));
    const first = await coordinator.acquireBatch([job('a1', 'alpha')], { maxJobs: 1 });
    expect(coordinator.currentCursor()).toBe('alpha');

    const blocked = await coordinator.acquireBatch([job('b1', 'beta')], { maxJobs: 1 });
    expect(blocked.reservations).toEqual([]);
    expect(blocked.cursorBefore).toBe('alpha');
    expect(blocked.cursor).toBe('alpha');
    expect(coordinator.currentCursor()).toBe('alpha');

    expect(first.reservations[0]!.release()).toBe(true);
    const afterRelease = await coordinator.acquireBatch([job('b1', 'beta')], { maxJobs: 1 });
    expect(afterRelease.reservations.map((entry) => entry.job.id)).toEqual(['b1']);
    expect(coordinator.currentCursor()).toBe('beta');
  });

  it('handles partial completions, duplicate releases, and stale handles after ID reuse', async () => {
    const coordinator = new FairBatchCoordinator(
      makeLimits(3, [
        ['primary', 2],
        ['burst', 1],
      ]),
    );

    const first = await coordinator.acquireBatch(
      [
        job('p1', 'alpha', 'primary', 1),
        job('p2', 'beta', 'primary', 1),
        job('b1', 'gamma', 'burst', 1),
      ],
      { maxJobs: 3 },
    );

    expect(first.reservations).toHaveLength(3);
    const [r1, r2, r3] = first.reservations;

    // Release only the burst reservation and one primary reservation; duplicate release is a no-op.
    expect(r3!.release()).toBe(true);
    expect(r3!.release()).toBe(false);
    expect(r3!.released).toBe(true);
    expect(r1!.release()).toBe(true);
    expect(r1!.release()).toBe(false);

    expect(coordinator.capacity()).toEqual({
      global: { inFlight: 1, limit: 3 },
      endpoints: new Map([
        ['primary', { inFlight: 1, limit: 2 }],
        ['burst', { inFlight: 0, limit: 1 }],
      ]),
    });

    // Re-acquiring a previously released ID is allowed; calling the old handle again must not release the new reservation.
    const reacquired = await coordinator.acquireBatch([job('p1', 'alpha', 'primary', 1)], {
      maxJobs: 1,
    });
    expect(reacquired.reservations.map((entry) => entry.job.id)).toEqual(['p1']);
    expect(r1!.release()).toBe(false);
    expect(coordinator.capacity().global.inFlight).toBe(2);

    // Remaining active ID is still protected against duplicate acquisition.
    await expect(
      coordinator.acquireBatch([job('p2', 'beta', 'primary', 1)], { maxJobs: 1 }),
    ).rejects.toThrow('Duplicate active dispatch job ID');

    expect(r2!.release()).toBe(true);
    expect(reacquired.reservations[0]!.release()).toBe(true);
    expect(coordinator.capacity()).toEqual({
      global: { inFlight: 0, limit: 3 },
      endpoints: new Map([
        ['primary', { inFlight: 0, limit: 2 }],
        ['burst', { inFlight: 0, limit: 1 }],
      ]),
    });
    expect(coordinator.activeJobIds().size).toBe(0);
  });

  it('keeps a noisy tenant from starving intermittent small tenants across multiple endpoints and records wait and peak metrics', async () => {
    const GLOBAL_LIMIT = 4;
    const ENDPOINT_LIMITS: readonly [string, number][] = [
      ['primary', 3],
      ['burst', 1],
    ];
    const coordinator = new FairBatchCoordinator(makeLimits(GLOBAL_LIMIT, ENDPOINT_LIMITS));

    const ROUNDS = 24;
    const CONTINUOUS_TENANTS = ['noisy', 'steady'] as const;
    const ALL_TENANTS = ['beta', 'delta', 'gamma', 'noisy', 'steady'] as const;
    const arrivalsByRound = new Map<
      number,
      readonly { tenantId: string; endpointId: string; priority: number }[]
    >([
      [1, [{ tenantId: 'delta', endpointId: 'burst', priority: 2 }]],
      [
        2,
        [
          { tenantId: 'beta', endpointId: 'primary', priority: 1 },
          { tenantId: 'beta', endpointId: 'primary', priority: 0 },
        ],
      ],
      [4, [{ tenantId: 'gamma', endpointId: 'primary', priority: 1 }]],
      [6, [{ tenantId: 'delta', endpointId: 'burst', priority: 1 }]],
      [9, [{ tenantId: 'beta', endpointId: 'primary', priority: 2 }]],
      [12, [{ tenantId: 'gamma', endpointId: 'burst', priority: 1 }]],
      [15, [{ tenantId: 'delta', endpointId: 'burst', priority: 0 }]],
      [18, [{ tenantId: 'beta', endpointId: 'primary', priority: 0 }]],
    ]);

    const seq = Object.fromEntries(ALL_TENANTS.map((t) => [t, 0])) as Record<string, number>;
    const dispatched = Object.fromEntries(ALL_TENANTS.map((t) => [t, 0])) as Record<string, number>;
    const completed = Object.fromEntries(ALL_TENANTS.map((t) => [t, 0])) as Record<string, number>;
    const currentWait = Object.fromEntries(CONTINUOUS_TENANTS.map((t) => [t, 0])) as Record<
      string,
      number
    >;
    const maxWaitOpportunities = Object.fromEntries(
      CONTINUOUS_TENANTS.map((t) => [t, 0]),
    ) as Record<string, number>;

    interface PendingCompletion {
      release: () => boolean;
      tenantId: string;
      completeAtRound: number;
    }

    const queue: FairDispatchJob[] = [];
    const inFlight: PendingCompletion[] = [];

    const enqueue = (tenantId: string, endpointId: string, priority: number): void => {
      const n = seq[tenantId]!;
      seq[tenantId] = n + 1;
      queue.push(job(`${tenantId}-${String(n).padStart(3, '0')}`, tenantId, endpointId, priority));
    };

    const countQueued = (tenantId: string): number =>
      queue.reduce((acc, entry) => (entry.tenantId === tenantId ? acc + 1 : acc), 0);

    for (let round = 0; round < ROUNDS; round++) {
      // Partial completions at each round.
      for (let i = inFlight.length - 1; i >= 0; i--) {
        const entry = inFlight[i]!;
        if (entry.completeAtRound > round) continue;
        expect(entry.release()).toBe(true);
        expect(entry.release()).toBe(false);
        completed[entry.tenantId] = (completed[entry.tenantId] ?? 0) + 1;
        inFlight.splice(i, 1);
      }

      while (countQueued('noisy') < 10) {
        enqueue('noisy', 'primary', seq['noisy']! % 2);
      }
      while (countQueued('steady') < 4) {
        enqueue('steady', 'primary', 0);
      }
      for (const arrival of arrivalsByRound.get(round) ?? []) {
        enqueue(arrival.tenantId, arrival.endpointId, arrival.priority);
      }

      const maxJobs = round % 3 === 0 ? 2 : 1;
      const result = await coordinator.acquireBatch(queue, { maxJobs });

      // Compare every committed batch with the pure planner against actual pre-batch capacity.
      const expected = planFairDispatchBatch(queue, result.capacityBefore, {
        cursor: result.cursorBefore,
        maxJobs,
      });
      expect(result.reservations.map((entry) => entry.job)).toEqual(expected.jobs);
      expect(result.capacityAfter).toEqual(expected.remainingCapacity);
      expect(result.cursor).toBe(expected.cursor);

      // Update queue and waiting opportunity counters for continuously eligible tenants.
      const eligibleBefore = new Set<string>();
      if (result.capacityBefore.global.inFlight < result.capacityBefore.global.limit) {
        for (const candidate of queue) {
          const ep = result.capacityBefore.endpoints.get(candidate.endpointId);
          if (ep && ep.inFlight < ep.limit) eligibleBefore.add(candidate.tenantId);
        }
      }

      const selectedTenants = new Set(result.reservations.map((entry) => entry.job.tenantId));
      if (result.reservations.length > 0) {
        for (const tenant of CONTINUOUS_TENANTS) {
          if (!eligibleBefore.has(tenant)) continue;
          if (selectedTenants.has(tenant)) {
            maxWaitOpportunities[tenant] = Math.max(
              maxWaitOpportunities[tenant]!,
              currentWait[tenant]!,
            );
            currentWait[tenant] = 0;
          } else {
            currentWait[tenant] = currentWait[tenant]! + 1;
          }
        }
      }

      for (const reservation of result.reservations) {
        const index = queue.findIndex((entry) => entry.id === reservation.job.id);
        expect(index).toBeGreaterThanOrEqual(0);
        queue.splice(index, 1);

        dispatched[reservation.job.tenantId] = (dispatched[reservation.job.tenantId] ?? 0) + 1;
        const duration = reservation.job.endpointId === 'burst' ? 2 : 3;
        inFlight.push({
          release: () => reservation.release(),
          tenantId: reservation.job.tenantId,
          completeAtRound: round + duration,
        });
      }
    }

    for (const tenant of CONTINUOUS_TENANTS) {
      maxWaitOpportunities[tenant] = Math.max(maxWaitOpportunities[tenant]!, currentWait[tenant]!);
    }

    // Drain remaining in-flight reservations.
    for (const entry of inFlight) {
      expect(entry.release()).toBe(true);
      expect(entry.release()).toBe(false);
      completed[entry.tenantId] = (completed[entry.tenantId] ?? 0) + 1;
    }

    const metrics = coordinator.metrics();
    expect(metrics.activeCount).toBe(0);
    expect(metrics.maxGlobalInFlight).toBeLessThanOrEqual(GLOBAL_LIMIT);
    expect(metrics.maxEndpointInFlight.get('primary')).toBeLessThanOrEqual(3);
    expect(metrics.maxEndpointInFlight.get('burst')).toBeLessThanOrEqual(1);
    expect(metrics.maxGlobalInFlight).toBeGreaterThan(1);

    expect(completed).toEqual(dispatched);
    expect(completed['beta']).toBe(4);
    expect(completed['gamma']).toBe(2);
    expect(completed['delta']).toBe(3);
    expect(completed['noisy']).toBeGreaterThan(0);
    expect(completed['steady']).toBeGreaterThan(0);
    expect(Math.abs(completed['noisy']! - completed['steady']!)).toBeLessThanOrEqual(2);
    expect(maxWaitOpportunities['noisy']).toBeLessThan(ALL_TENANTS.length);
    expect(maxWaitOpportunities['steady']).toBeLessThan(ALL_TENANTS.length);

    expect({
      maxGlobalInFlight: metrics.maxGlobalInFlight,
      maxPrimaryInFlight: metrics.maxEndpointInFlight.get('primary'),
      maxBurstInFlight: metrics.maxEndpointInFlight.get('burst'),
      completed,
      maxWaitOpportunities,
    }).toMatchInlineSnapshot(`
      {
        "completed": {
          "beta": 4,
          "delta": 3,
          "gamma": 2,
          "noisy": 10,
          "steady": 9,
        },
        "maxBurstInFlight": 1,
        "maxGlobalInFlight": 4,
        "maxPrimaryInFlight": 3,
        "maxWaitOpportunities": {
          "noisy": 2,
          "steady": 2,
        },
      }
    `);
  });
});
