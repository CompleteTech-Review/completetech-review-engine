import { describe, expect, it } from 'vitest';
import {
  selectFairDispatch,
  type FairDispatchCapacity,
  type FairDispatchJob,
} from '../src/fair-dispatch.js';

interface SimJob extends FairDispatchJob {
  durationTicks: number;
}

interface InFlightJob extends SimJob {
  completeAtTick: number;
}

interface SustainedLoadResult {
  dispatchTicks: number;
  drainEndTick: number;
  totalDecisions: number;
  eligibleDecisions: number;
  globalSaturationDecisions: number;
  endpointSaturationTicks: number;
  emptyWithGlobalRoomDecisions: number;
  endpointHoldReleases: number;
  duplicateSelections: number;
  maxGlobalInFlight: number;
  maxEndpointInFlight: Record<string, number>;
  dispatchedByTenant: Record<string, number>;
  completedByTenant: Record<string, number>;
  maxWaitOpportunities: Record<string, number>;
  finalQueuedByTenant: Record<string, number>;
  finalInFlight: number;
  firstDeltaDispatchTick: number | undefined;
  lastCursor: string | undefined;
  selectionOrder: string[];
}

const DISPATCH_TICKS = 60;
const GLOBAL_LIMIT = 4;
const ENDPOINT_LIMITS = { primary: 3, burst: 1 } as const;
const BURST_HOLD_RELEASE_TICK = 18;
const NOISY_QUEUE_FLOOR = 12;
const STEADY_QUEUE_FLOOR = 4;
const PRIMARY_DURATION_TICKS = 4;
const BURST_DURATION_TICKS = 3;

const WORKLOAD_TENANTS = ['beta', 'delta', 'gamma', 'noisy', 'steady'] as const;

const INTERMITTENT_ARRIVALS: ReadonlyMap<
  number,
  readonly { tenantId: string; endpointId: string; priority: number; durationTicks: number }[]
> = new Map([
  [
    4,
    [
      { tenantId: 'delta', endpointId: 'burst', priority: 1, durationTicks: BURST_DURATION_TICKS },
      { tenantId: 'delta', endpointId: 'burst', priority: 0, durationTicks: BURST_DURATION_TICKS },
    ],
  ],
  [
    6,
    [
      {
        tenantId: 'beta',
        endpointId: 'primary',
        priority: 0,
        durationTicks: PRIMARY_DURATION_TICKS,
      },
      {
        tenantId: 'beta',
        endpointId: 'primary',
        priority: 1,
        durationTicks: PRIMARY_DURATION_TICKS,
      },
    ],
  ],
  [
    10,
    [
      {
        tenantId: 'gamma',
        endpointId: 'primary',
        priority: 0,
        durationTicks: PRIMARY_DURATION_TICKS,
      },
    ],
  ],
  [
    20,
    [
      {
        tenantId: 'beta',
        endpointId: 'primary',
        priority: 0,
        durationTicks: PRIMARY_DURATION_TICKS,
      },
      {
        tenantId: 'beta',
        endpointId: 'primary',
        priority: 1,
        durationTicks: PRIMARY_DURATION_TICKS,
      },
    ],
  ],
  [
    24,
    [
      {
        tenantId: 'gamma',
        endpointId: 'primary',
        priority: 0,
        durationTicks: PRIMARY_DURATION_TICKS,
      },
    ],
  ],
  [
    28,
    [{ tenantId: 'delta', endpointId: 'burst', priority: 0, durationTicks: BURST_DURATION_TICKS }],
  ],
  [
    34,
    [
      {
        tenantId: 'beta',
        endpointId: 'primary',
        priority: 0,
        durationTicks: PRIMARY_DURATION_TICKS,
      },
      {
        tenantId: 'beta',
        endpointId: 'primary',
        priority: 1,
        durationTicks: PRIMARY_DURATION_TICKS,
      },
    ],
  ],
  [
    38,
    [
      {
        tenantId: 'gamma',
        endpointId: 'primary',
        priority: 0,
        durationTicks: PRIMARY_DURATION_TICKS,
      },
    ],
  ],
  [
    48,
    [
      {
        tenantId: 'beta',
        endpointId: 'primary',
        priority: 0,
        durationTicks: PRIMARY_DURATION_TICKS,
      },
      {
        tenantId: 'beta',
        endpointId: 'primary',
        priority: 1,
        durationTicks: PRIMARY_DURATION_TICKS,
      },
    ],
  ],
]);

function makeTenantRecord(): Record<string, number> {
  return Object.fromEntries(WORKLOAD_TENANTS.map((tenant) => [tenant, 0]));
}

function buildCapacity(
  endpointInFlight: Map<string, number>,
  globalInFlight: number,
): FairDispatchCapacity {
  return {
    global: { inFlight: globalInFlight, limit: GLOBAL_LIMIT },
    endpoints: new Map(
      Object.entries(ENDPOINT_LIMITS).map(([id, limit]) => [
        id,
        { inFlight: endpointInFlight.get(id) ?? 0, limit },
      ]),
    ),
  };
}

function assertCapacityCompliance(
  endpointInFlight: Map<string, number>,
  globalInFlight: number,
  inFlight: readonly InFlightJob[],
): void {
  expect(globalInFlight).toBe(inFlight.length);
  expect(globalInFlight).toBeGreaterThanOrEqual(0);
  expect(globalInFlight).toBeLessThanOrEqual(GLOBAL_LIMIT);
  let sumEndpoints = 0;
  for (const [endpointId, limit] of Object.entries(ENDPOINT_LIMITS)) {
    const count = endpointInFlight.get(endpointId) ?? 0;
    expect(count).toBeGreaterThanOrEqual(0);
    expect(count).toBeLessThanOrEqual(limit);
    sumEndpoints += count;
  }
  expect(sumEndpoints).toBe(globalInFlight);
}

function runSustainedFairDispatchFixture(): SustainedLoadResult {
  const queue: SimJob[] = [];
  const inFlight: InFlightJob[] = [
    {
      id: 'burst-hold-0',
      tenantId: 'system',
      endpointId: 'burst',
      priority: 0,
      durationTicks: BURST_HOLD_RELEASE_TICK,
      completeAtTick: BURST_HOLD_RELEASE_TICK,
    },
  ];
  const endpointInFlight = new Map<string, number>([
    ['primary', 0],
    ['burst', 1],
  ]);
  let globalInFlight = 1;
  let endpointHoldReleases = 0;

  const dispatchedByTenant = makeTenantRecord();
  const completedByTenant = makeTenantRecord();
  const maxWaitOpportunities = makeTenantRecord();
  const currentWait = makeTenantRecord();
  const nextJobSeq = makeTenantRecord();

  const selectedIds = new Set<string>();
  const selectionOrder: string[] = [];
  const maxEndpointInFlight: Record<string, number> = { primary: 0, burst: 1 };
  let maxGlobalInFlight = 1;
  let duplicateSelections = 0;
  let totalDecisions = 0;
  let eligibleDecisions = 0;
  let globalSaturationDecisions = 0;
  let endpointSaturationTicks = 0;
  let emptyWithGlobalRoomDecisions = 0;
  let firstDeltaDispatchTick: number | undefined;
  let cursor: string | undefined;

  const completeDueJobs = (tick: number): void => {
    for (let i = inFlight.length - 1; i >= 0; i--) {
      const entry = inFlight[i]!;
      if (entry.completeAtTick > tick) continue;
      inFlight.splice(i, 1);
      globalInFlight -= 1;
      endpointInFlight.set(entry.endpointId, (endpointInFlight.get(entry.endpointId) ?? 0) - 1);
      if (entry.tenantId === 'system') {
        endpointHoldReleases += 1;
      } else {
        completedByTenant[entry.tenantId] = (completedByTenant[entry.tenantId] ?? 0) + 1;
      }
    }
  };

  const countQueued = (tenantId: string): number =>
    queue.reduce((count, entry) => (entry.tenantId === tenantId ? count + 1 : count), 0);

  const enqueue = (
    tenantId: string,
    endpointId: string,
    priority: number,
    durationTicks: number,
  ): void => {
    const seq = nextJobSeq[tenantId] ?? 0;
    nextJobSeq[tenantId] = seq + 1;
    queue.push({
      id: `${tenantId}-${String(seq).padStart(3, '0')}`,
      tenantId,
      endpointId,
      priority,
      durationTicks,
    });
  };

  for (let tick = 0; tick < DISPATCH_TICKS; tick++) {
    completeDueJobs(tick);

    while (countQueued('noisy') < NOISY_QUEUE_FLOOR) {
      const seq = nextJobSeq['noisy'] ?? 0;
      enqueue('noisy', 'primary', seq % 2, PRIMARY_DURATION_TICKS);
    }
    while (countQueued('steady') < STEADY_QUEUE_FLOOR) {
      enqueue('steady', 'primary', 0, PRIMARY_DURATION_TICKS);
    }
    for (const arrival of INTERMITTENT_ARRIVALS.get(tick) ?? []) {
      enqueue(arrival.tenantId, arrival.endpointId, arrival.priority, arrival.durationTicks);
    }

    assertCapacityCompliance(endpointInFlight, globalInFlight, inFlight);

    const eligibleTenants = new Set<string>();
    if (globalInFlight < GLOBAL_LIMIT) {
      for (const job of queue) {
        const limit = ENDPOINT_LIMITS[job.endpointId as keyof typeof ENDPOINT_LIMITS];
        const current = endpointInFlight.get(job.endpointId) ?? 0;
        if (limit !== undefined && current < limit) {
          eligibleTenants.add(job.tenantId);
        }
      }
    }

    const burstFull = (endpointInFlight.get('burst') ?? 0) >= ENDPOINT_LIMITS.burst;
    const hasDeltaWaiting = queue.some((entry) => entry.tenantId === 'delta');
    if (burstFull && hasDeltaWaiting) {
      endpointSaturationTicks += 1;
    }

    const previousCursor = cursor;
    const capacity = buildCapacity(endpointInFlight, globalInFlight);
    const result = selectFairDispatch(queue, capacity, cursor);
    totalDecisions += 1;
    cursor = result.cursor;

    if (globalInFlight >= GLOBAL_LIMIT) {
      globalSaturationDecisions += 1;
      expect(result.job).toBeUndefined();
      expect(result.cursor).toBe(previousCursor);
      continue;
    }

    if (result.job === undefined) {
      emptyWithGlobalRoomDecisions += 1;
      expect(result.cursor).toBe(previousCursor);
      continue;
    }

    eligibleDecisions += 1;
    const selected = result.job;
    if (selectedIds.has(selected.id)) {
      duplicateSelections += 1;
    }
    selectedIds.add(selected.id);

    const queueIndex = queue.findIndex((entry) => entry.id === selected.id);
    expect(queueIndex).toBeGreaterThanOrEqual(0);
    queue.splice(queueIndex, 1);

    globalInFlight += 1;
    const updatedEndpointCount = (endpointInFlight.get(selected.endpointId) ?? 0) + 1;
    endpointInFlight.set(selected.endpointId, updatedEndpointCount);
    inFlight.push({ ...selected, completeAtTick: tick + selected.durationTicks });

    maxGlobalInFlight = Math.max(maxGlobalInFlight, globalInFlight);
    maxEndpointInFlight[selected.endpointId] = Math.max(
      maxEndpointInFlight[selected.endpointId] ?? 0,
      updatedEndpointCount,
    );
    assertCapacityCompliance(endpointInFlight, globalInFlight, inFlight);

    dispatchedByTenant[selected.tenantId] = (dispatchedByTenant[selected.tenantId] ?? 0) + 1;
    selectionOrder.push(selected.tenantId);

    if (selected.tenantId === 'delta' && firstDeltaDispatchTick === undefined) {
      firstDeltaDispatchTick = tick;
    }

    for (const tenant of eligibleTenants) {
      if (tenant === selected.tenantId) {
        maxWaitOpportunities[tenant] = Math.max(
          maxWaitOpportunities[tenant] ?? 0,
          currentWait[tenant] ?? 0,
        );
        currentWait[tenant] = 0;
      } else {
        currentWait[tenant] = (currentWait[tenant] ?? 0) + 1;
      }
    }
  }

  for (const tenant of WORKLOAD_TENANTS) {
    maxWaitOpportunities[tenant] = Math.max(
      maxWaitOpportunities[tenant] ?? 0,
      currentWait[tenant] ?? 0,
    );
  }

  let drainTick = DISPATCH_TICKS;
  while (inFlight.length > 0) {
    completeDueJobs(drainTick);
    assertCapacityCompliance(endpointInFlight, globalInFlight, inFlight);
    if (inFlight.length > 0) {
      drainTick += 1;
    }
  }

  const finalQueuedByTenant = makeTenantRecord();
  for (const entry of queue) {
    finalQueuedByTenant[entry.tenantId] = (finalQueuedByTenant[entry.tenantId] ?? 0) + 1;
  }

  return {
    dispatchTicks: DISPATCH_TICKS,
    drainEndTick: drainTick,
    totalDecisions,
    eligibleDecisions,
    globalSaturationDecisions,
    endpointSaturationTicks,
    emptyWithGlobalRoomDecisions,
    endpointHoldReleases,
    duplicateSelections,
    maxGlobalInFlight,
    maxEndpointInFlight,
    dispatchedByTenant,
    completedByTenant,
    maxWaitOpportunities,
    finalQueuedByTenant,
    finalInFlight: inFlight.length,
    firstDeltaDispatchTick,
    lastCursor: cursor,
    selectionOrder,
  };
}

describe('fair dispatch sustained load exercise', () => {
  it('maintains round-robin progress, capacity compliance, and recovery deterministically', () => {
    const firstRun = runSustainedFairDispatchFixture();
    const secondRun = runSustainedFairDispatchFixture();

    expect(secondRun).toEqual(firstRun);

    expect(firstRun.duplicateSelections).toBe(0);
    expect(firstRun.globalSaturationDecisions).toBeGreaterThan(0);
    expect(firstRun.endpointSaturationTicks).toBeGreaterThan(0);
    expect(firstRun.endpointHoldReleases).toBe(1);
    expect(firstRun.finalInFlight).toBe(0);

    expect(firstRun.maxGlobalInFlight).toBeLessThanOrEqual(GLOBAL_LIMIT);
    expect(firstRun.maxEndpointInFlight['primary']).toBeLessThanOrEqual(ENDPOINT_LIMITS.primary);
    expect(firstRun.maxEndpointInFlight['burst']).toBeLessThanOrEqual(ENDPOINT_LIMITS.burst);

    // Every dispatched job completes during drain.
    expect(firstRun.completedByTenant).toEqual(firstRun.dispatchedByTenant);

    // Intermittent tenants and the endpoint-blocked tenant all receive full service.
    expect(firstRun.completedByTenant['beta']).toBe(8);
    expect(firstRun.completedByTenant['gamma']).toBe(3);
    expect(firstRun.completedByTenant['delta']).toBe(3);
    expect(firstRun.finalQueuedByTenant['beta']).toBe(0);
    expect(firstRun.finalQueuedByTenant['gamma']).toBe(0);
    expect(firstRun.finalQueuedByTenant['delta']).toBe(0);

    // Delta is never dispatched while the burst endpoint is full, then is served after recovery.
    expect(firstRun.firstDeltaDispatchTick).toBeGreaterThanOrEqual(BURST_HOLD_RELEASE_TICK);

    // Continuously eligible tenants ('noisy' and 'steady') strictly alternate relative to each other.
    const continuousOrder = firstRun.selectionOrder.filter(
      (tenant) => tenant === 'noisy' || tenant === 'steady',
    );
    expect(continuousOrder.length).toBeGreaterThan(10);
    for (let i = 1; i < continuousOrder.length; i++) {
      expect(continuousOrder[i]).not.toBe(continuousOrder[i - 1]);
    }
    expect(
      Math.abs(
        (firstRun.completedByTenant['noisy'] ?? 0) - (firstRun.completedByTenant['steady'] ?? 0),
      ),
    ).toBeLessThanOrEqual(1);

    // Bounded worst wait in eligible dispatch opportunities for every workload tenant.
    for (const tenant of WORKLOAD_TENANTS) {
      expect(firstRun.maxWaitOpportunities[tenant]).toBeLessThan(WORKLOAD_TENANTS.length);
    }

    // Reproducible exact summary snapshot for the accompanying evaluation note.
    expect({
      totalDecisions: firstRun.totalDecisions,
      eligibleDecisions: firstRun.eligibleDecisions,
      globalSaturationDecisions: firstRun.globalSaturationDecisions,
      endpointSaturationTicks: firstRun.endpointSaturationTicks,
      emptyWithGlobalRoomDecisions: firstRun.emptyWithGlobalRoomDecisions,
      firstDeltaDispatchTick: firstRun.firstDeltaDispatchTick,
      drainEndTick: firstRun.drainEndTick,
      completedByTenant: firstRun.completedByTenant,
      maxWaitOpportunities: firstRun.maxWaitOpportunities,
    }).toMatchInlineSnapshot(`
      {
        "completedByTenant": {
          "beta": 8,
          "delta": 3,
          "gamma": 3,
          "noisy": 17,
          "steady": 17,
        },
        "drainEndTick": 63,
        "eligibleDecisions": 48,
        "emptyWithGlobalRoomDecisions": 8,
        "endpointSaturationTicks": 16,
        "firstDeltaDispatchTick": 19,
        "globalSaturationDecisions": 4,
        "maxWaitOpportunities": {
          "beta": 3,
          "delta": 1,
          "gamma": 2,
          "noisy": 3,
          "steady": 3,
        },
        "totalDecisions": 60,
      }
    `);
  });
});
