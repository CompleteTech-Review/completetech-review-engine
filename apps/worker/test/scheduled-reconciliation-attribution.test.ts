import { describe, expect, it } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import { startDeliverySchedule, type DeliveryMetricOutcome } from '../src/delivery-schedule.js';
import {
  createBoundDeliveryStatusSink,
  type BoundDeliveryStatusRecord,
  type DeliveryReconciliationBinding,
  type TenantScopedDeliveryStatusWriter,
} from '../src/delivery-reconciliation-binding.js';

const outcomes: DeliveryMetricOutcome[] = [
  'observed_failures',
  'accepted_requests',
  'alert_conditions',
  'unavailable_work',
];

function delivery(id: number, statusCode: number): Delivery {
  return { id, statusCode, deliveredAt: '2026-01-01T00:00:00Z', redelivery: false };
}

function sameRecord(a: BoundDeliveryStatusRecord, b: BoundDeliveryStatusRecord): boolean {
  return (
    a.tenantId === b.tenantId &&
    a.app === b.app &&
    a.ingressDeliveryId === b.ingressDeliveryId &&
    a.observationId === b.observationId &&
    a.deliveredAt === b.deliveredAt &&
    a.statusCode === b.statusCode &&
    a.redelivery === b.redelivery
  );
}

class RecordingTenantWriter implements TenantScopedDeliveryStatusWriter {
  private readonly recordsByIdentity = new Map<string, BoundDeliveryStatusRecord>();
  writes: BoundDeliveryStatusRecord[] = [];

  async record(entry: BoundDeliveryStatusRecord): Promise<void> {
    const key = `${entry.app}:${entry.observationId}`;
    const previous = this.recordsByIdentity.get(key);
    if (previous && !sameRecord(previous, entry)) throw new Error('conflicting replay');
    if (!previous) {
      const copy = { ...entry };
      this.recordsByIdentity.set(key, copy);
      this.writes.push(copy);
    }
  }

  values(): BoundDeliveryStatusRecord[] {
    return [...this.recordsByIdentity.values()].map((record) => ({ ...record }));
  }
}

describe('scheduled reconciliation attribution', () => {
  it('attributes bindings, redrive and per-app metrics, then recovers idempotently', async () => {
    let now = 0;
    let onInterval: (() => void) | undefined;
    let intervalMs = 0;
    const intervalHandle = null as unknown as ReturnType<typeof setInterval>;
    const clock = {
      now: () => now,
      setInterval: (callback: () => void, milliseconds: number) => {
        onInterval = callback;
        intervalMs = milliseconds;
        return intervalHandle;
      },
      clearInterval: (handle: ReturnType<typeof setInterval>) => {
        expect(handle).toBe(intervalHandle);
        onInterval = undefined;
      },
    };

    const bindings = new Map<string, DeliveryReconciliationBinding>([
      [
        'review:7',
        {
          app: 'review',
          observationId: 7,
          tenantId: 'tenant-review',
          ingressDeliveryId: 'ingress-review-7',
        },
      ],
      [
        'planner:7',
        {
          app: 'planner',
          observationId: 7,
          tenantId: 'tenant-planner',
          ingressDeliveryId: 'ingress-planner-7',
        },
      ],
      [
        'review:8',
        {
          app: 'review',
          observationId: 8,
          tenantId: 'tenant-review',
          ingressDeliveryId: 'ingress-review-8',
        },
      ],
    ]);
    let resolverAvailable = false;
    const writer = new RecordingTenantWriter();
    const sink = createBoundDeliveryStatusSink({
      resolveBinding: async ({ app, observationId }) => {
        if (!resolverAvailable && app === 'review' && observationId === 8) return null;
        return bindings.get(`${app}:${observationId}`);
      },
      writer,
    });

    let includeConflictingReplay = true;
    const metricsRows: Array<readonly [App, DeliveryMetricOutcome, number]> = [];
    let finishMetrics: (() => void) | undefined;
    const accepted: Array<[App, number]> = [];
    const historyReads: Array<[App, number]> = [];
    const stop = startDeliverySchedule({
      clock,
      metrics: {
        record: async (app, outcome, value) => {
          metricsRows.push([app, outcome, value]);
          if (app === 'planner' && outcome === 'unavailable_work') finishMetrics?.();
        },
      },
      list: async () => [],
      readListing: async (app) => ({
        complete: true,
        deliveries:
          app === 'review'
            ? [
                delivery(7, 500),
                delivery(8, 502),
                ...(includeConflictingReplay ? [delivery(7, 503)] : []),
              ]
            : [delivery(7, 500)],
      }),
      sink,
      readHistory: async (app, id) => {
        historyReads.push([app, id]);
        if (app === 'review' && id === 8 && !resolverAvailable) return null;
        return {
          attempts: [
            {
              attemptId: `${app}-${id}-confirmed`,
              completedAt: 0,
              outcome: app === 'review' && id === 7 && now === 300_000 ? 'failed' : 'succeeded',
            },
          ],
          unresolvedRequestIds: [],
        };
      },
      claimAndRedrive: async (app, id) => {
        accepted.push([app, id]);
        return 'accepted';
      },
      baseDelayMs: 300_000,
      maxDelayMs: 2_400_000,
    });

    async function tick(
      at: number,
      expected: ReadonlyArray<readonly [App, DeliveryMetricOutcome, number]>,
    ) {
      expect(intervalMs).toBe(300_000);
      now = at;
      const done = new Promise<void>((resolve) => {
        finishMetrics = resolve;
      });
      onInterval?.();
      await done;
      for (let turn = 0; turn < 8; turn++) await Promise.resolve();
      expect(metricsRows.splice(0)).toEqual(expected);
      finishMetrics = undefined;
    }

    try {
      await tick(300_000, [
        ...outcomes.map((outcome, index) => ['review', outcome, [2, 1, 0, 3][index]!] as const),
        ...outcomes.map((outcome, index) => ['planner', outcome, [1, 0, 0, 0][index]!] as const),
      ]);
      expect(accepted).toEqual([['review', 7]]);
      expect(writer.values()).toEqual([
        {
          tenantId: 'tenant-review',
          app: 'review',
          ingressDeliveryId: 'ingress-review-7',
          observationId: 7,
          deliveredAt: '2026-01-01T00:00:00Z',
          statusCode: 500,
          redelivery: false,
        },
        {
          tenantId: 'tenant-planner',
          app: 'planner',
          ingressDeliveryId: 'ingress-planner-7',
          observationId: 7,
          deliveredAt: '2026-01-01T00:00:00Z',
          statusCode: 500,
          redelivery: false,
        },
      ]);
      expect(historyReads).toEqual([
        ['review', 7],
        ['review', 8],
        ['planner', 7],
      ]);

      resolverAvailable = true;
      includeConflictingReplay = false;
      await tick(600_000, [
        ...outcomes.map((outcome, index) => ['review', outcome, [2, 0, 0, 0][index]!] as const),
        ...outcomes.map((outcome, index) => ['planner', outcome, [1, 0, 0, 0][index]!] as const),
      ]);
      expect(accepted).toEqual([['review', 7]]);
      expect(writer.values()).toHaveLength(3);
      expect(writer.values()).toContainEqual({
        tenantId: 'tenant-review',
        app: 'review',
        ingressDeliveryId: 'ingress-review-8',
        observationId: 8,
        deliveredAt: '2026-01-01T00:00:00Z',
        statusCode: 502,
        redelivery: false,
      });
      expect(writer.writes).toHaveLength(3);
    } finally {
      await stop();
    }
    expect(onInterval).toBeUndefined();
  });
});
