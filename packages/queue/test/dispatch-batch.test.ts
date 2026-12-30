import { describe, expect, it } from 'vitest';
import { planFairDispatchBatch } from '../src/dispatch-batch.js';
import type { FairDispatchJob } from '../src/fair-dispatch.js';

const job = (
  id: string,
  tenantId: string,
  endpointId = 'shared',
  priority = 0,
): FairDispatchJob => ({ id, tenantId, endpointId, priority });

const capacity = (
  globalInFlight = 0,
  globalLimit = 10,
  endpoints = new Map([['shared', { inFlight: 0, limit: 10 }]]),
) => ({ global: { inFlight: globalInFlight, limit: globalLimit }, endpoints });

describe('fair dispatch batch planner', () => {
  it('accounts each proposal before selecting the next and returns the next cursor', () => {
    const jobs = [
      job('busy-low', 'busy', 'shared', 1),
      job('busy-high', 'busy', 'shared', 9),
      job('small-1', 'small-1'),
      job('small-2', 'small-2'),
    ];
    const snapshot = capacity(1, 4, new Map([['shared', { inFlight: 0, limit: 3 }]]));
    const result = planFairDispatchBatch(jobs, snapshot, { cursor: 'busy', maxJobs: 5 });

    expect(result.jobs.map(({ id }) => id)).toEqual(['small-1', 'small-2', 'busy-high']);
    expect(result.cursor).toBe('busy');
    expect(result.remainingCapacity).toEqual({
      global: { inFlight: 4, limit: 4 },
      endpoints: new Map([['shared', { inFlight: 3, limit: 3 }]]),
    });
    expect(snapshot).toEqual(capacity(1, 4, new Map([['shared', { inFlight: 0, limit: 3 }]])));
  });

  it('rejects duplicate identities and invalid batch bounds without changing caller state', () => {
    const snapshot = capacity();
    expect(() =>
      planFairDispatchBatch([job('same', 'a'), job('same', 'b')], snapshot, { maxJobs: 2 }),
    ).toThrow('Duplicate dispatch job ID');
    expect(() => planFairDispatchBatch([job('a', 'a')], snapshot, { maxJobs: 0 })).toThrow();
    expect(snapshot).toEqual(capacity());
  });

  it('keeps tenant priority, rotates arrivals across sustained batches, and recovers released capacity', () => {
    const backlog = Array.from({ length: 40 }, (_, index) =>
      job(`busy-${index}`, 'busy', 'shared', 2),
    );
    let cursor: string | undefined;
    let released = false;
    const selectedByBatch: string[][] = [];
    for (let batch = 0; batch < 8; batch++) {
      const smallTenant = `small-${batch % 2}`;
      const jobs = [
        ...backlog,
        job(`busy-top-${batch}`, 'busy', 'shared', 10),
        job(`${smallTenant}-${batch}`, smallTenant, batch % 3 === 0 ? 'secondary' : 'shared', 1),
      ];
      // Shared endpoint is saturated for the first batch and released before batch two.
      const snapshot = capacity(
        released ? 0 : 2,
        released ? 4 : 2,
        new Map([
          ['shared', { inFlight: released ? 0 : 2, limit: released ? 3 : 2 }],
          ['secondary', { inFlight: 0, limit: 1 }],
        ]),
      );
      const result = planFairDispatchBatch(jobs, snapshot, { cursor, maxJobs: 3 });
      cursor = result.cursor;
      selectedByBatch.push(result.jobs.map(({ id }) => id));
      if (batch === 0) {
        expect(result.jobs).toEqual([]);
        expect(result.cursor).toBeUndefined();
        released = true;
      } else {
        expect(result.jobs.length).toBeLessThanOrEqual(3);
        expect(new Set(result.jobs.map(({ id }) => id)).size).toBe(result.jobs.length);
        const firstBusy = result.jobs.find(({ tenantId }) => tenantId === 'busy');
        if (firstBusy) expect(firstBusy.priority).toBe(10);
        expect(result.remainingCapacity.global.inFlight).toBeLessThanOrEqual(
          result.remainingCapacity.global.limit,
        );
        for (const value of result.remainingCapacity.endpoints.values())
          expect(value.inFlight).toBeLessThanOrEqual(value.limit);
      }
    }
    expect(
      selectedByBatch
        .slice(1)
        .flat()
        .some((id) => id.startsWith('small-')),
    ).toBe(true);
    expect(
      selectedByBatch
        .slice(1)
        .flat()
        .some((id) => id.startsWith('busy-top-')),
    ).toBe(true);
  });
});
