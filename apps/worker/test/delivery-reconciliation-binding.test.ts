import { describe, expect, it, vi } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import {
  observeDeliveriesWithCompleteness,
  type DeliveryObservation,
} from '../src/delivery-observations.js';
import {
  createBoundDeliveryStatusSink,
  DeliveryReconciliationBindingError,
  type BoundDeliveryStatusRecord,
  type DeliveryBindingResolver,
  type DeliveryReconciliationBinding,
  type TenantScopedDeliveryStatusWriter,
} from '../src/delivery-reconciliation-binding.js';

const delivery = (
  id: number,
  statusCode: number,
  overrides: Partial<Pick<Delivery, 'deliveredAt' | 'redelivery'>> = {},
): Delivery => ({
  id,
  statusCode,
  deliveredAt: overrides.deliveredAt ?? '2026-01-01T00:00:00Z',
  redelivery: overrides.redelivery ?? false,
});

/** Test fake modeling an idempotent tenant-scoped delivery_reconciliations writer. */
class IdempotentRecordingFake implements TenantScopedDeliveryStatusWriter {
  private readonly byAppAndObservation = new Map<string, BoundDeliveryStatusRecord>();
  private readonly byTenantAppAndIngress = new Map<string, BoundDeliveryStatusRecord>();
  failNextAck = false;

  async record(entry: BoundDeliveryStatusRecord): Promise<void> {
    const copy: BoundDeliveryStatusRecord = {
      tenantId: entry.tenantId,
      app: entry.app,
      ingressDeliveryId: entry.ingressDeliveryId,
      observationId: entry.observationId,
      deliveredAt: entry.deliveredAt,
      statusCode: entry.statusCode,
      redelivery: entry.redelivery,
    };
    const appObsKey = `${copy.app}:${copy.observationId}`;
    const tenantIngressKey = `${copy.tenantId}:${copy.app}:${copy.ingressDeliveryId}`;

    const existingByObs = this.byAppAndObservation.get(appObsKey);
    const existingByIngress = this.byTenantAppAndIngress.get(tenantIngressKey);

    if (existingByObs && !recordsEqual(existingByObs, copy)) {
      throw new Error('Conflicting delivery status record for app observation');
    }
    if (existingByIngress && !recordsEqual(existingByIngress, copy)) {
      throw new Error('Conflicting delivery status record for ingress delivery');
    }

    if (!existingByObs) this.byAppAndObservation.set(appObsKey, copy);
    if (!existingByIngress) this.byTenantAppAndIngress.set(tenantIngressKey, copy);

    if (this.failNextAck) {
      this.failNextAck = false;
      throw new Error('Acknowledgement lost after commit');
    }
  }

  get(app: App, observationId: number): BoundDeliveryStatusRecord | undefined {
    const record = this.byAppAndObservation.get(`${app}:${observationId}`);
    return record ? { ...record } : undefined;
  }

  values(): BoundDeliveryStatusRecord[] {
    return [...this.byAppAndObservation.values()].map((record) => ({ ...record }));
  }
}

function recordsEqual(a: BoundDeliveryStatusRecord, b: BoundDeliveryStatusRecord): boolean {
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

describe('createBoundDeliveryStatusSink', () => {
  it('forwards a copied, bounded projection and strips extra fields', async () => {
    const recorded: BoundDeliveryStatusRecord[] = [];
    let observedQuery: { app: App; observationId: number } | undefined;

    const resolveBinding: DeliveryBindingResolver = async (query) => {
      observedQuery = { ...query };
      // Mutating the query passed to the resolver must not affect the recheck or output.
      (query as { app: string; observationId: number }).app = 'planner';
      (query as { observationId: number }).observationId = 999;
      return {
        app: 'review',
        observationId: 42,
        tenantId: '11111111-1111-4111-8111-111111111111',
        ingressDeliveryId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        extraSecret: 'must-not-leak',
      } as DeliveryReconciliationBinding;
    };

    const writer: TenantScopedDeliveryStatusWriter = {
      async record(entry) {
        recorded.push(entry);
      },
    };

    const sink = createBoundDeliveryStatusSink({ resolveBinding, writer });
    const observation = {
      app: 'review' as const,
      ...delivery(42, 502, { redelivery: true }),
      payload: { secret: 'must-not-leak' },
    } as DeliveryObservation;

    await sink.record(observation);

    expect(observedQuery).toEqual({ app: 'review', observationId: 42 });
    expect(recorded).toEqual([
      {
        tenantId: '11111111-1111-4111-8111-111111111111',
        app: 'review',
        ingressDeliveryId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        observationId: 42,
        deliveredAt: '2026-01-01T00:00:00Z',
        statusCode: 502,
        redelivery: true,
      },
    ]);
    expect(Object.keys(recorded[0]!).sort()).toEqual([
      'app',
      'deliveredAt',
      'ingressDeliveryId',
      'observationId',
      'redelivery',
      'statusCode',
      'tenantId',
    ]);
  });

  it('keeps two apps sharing the same numeric observation ID isolated', async () => {
    const fake = new IdempotentRecordingFake();
    const bindings = new Map<string, DeliveryReconciliationBinding>([
      [
        'review:7',
        {
          app: 'review',
          observationId: 7,
          tenantId: '11111111-1111-4111-8111-111111111111',
          ingressDeliveryId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        },
      ],
      [
        'planner:7',
        {
          app: 'planner',
          observationId: 7,
          tenantId: '22222222-2222-4222-8222-222222222222',
          ingressDeliveryId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        },
      ],
    ]);

    const sink = createBoundDeliveryStatusSink({
      resolveBinding: async ({ app, observationId }) => bindings.get(`${app}:${observationId}`),
      writer: fake,
    });

    const result = await observeDeliveriesWithCompleteness(
      async (app) => ({
        deliveries: [delivery(7, app === 'review' ? 500 : 204)],
        complete: true,
      }),
      sink,
    );

    expect(result.review.recorded).toBe(1);
    expect(result.review.sinkFailed).toBe(0);
    expect(result.planner.recorded).toBe(1);
    expect(result.planner.sinkFailed).toBe(0);
    expect(fake.get('review', 7)).toEqual({
      tenantId: '11111111-1111-4111-8111-111111111111',
      app: 'review',
      ingressDeliveryId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      observationId: 7,
      deliveredAt: '2026-01-01T00:00:00Z',
      statusCode: 500,
      redelivery: false,
    });
    expect(fake.get('planner', 7)).toEqual({
      tenantId: '22222222-2222-4222-8222-222222222222',
      app: 'planner',
      ingressDeliveryId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      observationId: 7,
      deliveredAt: '2026-01-01T00:00:00Z',
      statusCode: 204,
      redelivery: false,
    });
  });

  it('rejects missing mappings without inferring a GUID from the REST ID', async () => {
    const fake = new IdempotentRecordingFake();
    const writerSpy = vi.spyOn(fake, 'record');

    const sink = createBoundDeliveryStatusSink({
      resolveBinding: async ({ app, observationId }) =>
        app === 'review' && observationId === 20
          ? {
              app: 'review',
              observationId: 20,
              tenantId: '11111111-1111-4111-8111-111111111111',
              ingressDeliveryId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            }
          : null,
      writer: fake,
    });

    await expect(sink.record({ app: 'review', ...delivery(10, 503) })).rejects.toBeInstanceOf(
      DeliveryReconciliationBindingError,
    );
    expect(writerSpy).not.toHaveBeenCalled();

    const result = await observeDeliveriesWithCompleteness(
      async (app) =>
        app === 'review'
          ? { deliveries: [delivery(10, 503), delivery(20, 500)], complete: true }
          : { deliveries: [], complete: true },
      sink,
    );

    expect(result.review.observed).toBe(2);
    expect(result.review.recorded).toBe(1);
    expect(result.review.sinkFailed).toBe(1);
    expect(result.review.unsuccessful).toHaveLength(2);
    expect(fake.values()).toHaveLength(1);
    expect(fake.get('review', 10)).toBeUndefined();
    expect(fake.get('review', 20)?.ingressDeliveryId).toBe('cccccccc-cccc-4ccc-8ccc-cccccccccccc');
  });

  it('rejects stale or contradictory bindings with no side effects', async () => {
    const writerRecord = vi.fn(async () => {});
    const contradictoryCases: Array<[string, () => Promise<unknown>]> = [
      [
        'wrong app',
        async () => ({
          app: 'planner',
          observationId: 12,
          tenantId: '11111111-1111-4111-8111-111111111111',
          ingressDeliveryId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        }),
      ],
      [
        'stale observation ID',
        async () => ({
          app: 'review',
          observationId: 11,
          tenantId: '11111111-1111-4111-8111-111111111111',
          ingressDeliveryId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        }),
      ],
      [
        'non-unique array result',
        async () => [
          {
            app: 'review',
            observationId: 12,
            tenantId: '11111111-1111-4111-8111-111111111111',
            ingressDeliveryId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
          },
        ],
      ],
      [
        'blank tenantId',
        async () => ({
          app: 'review',
          observationId: 12,
          tenantId: '   ',
          ingressDeliveryId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        }),
      ],
      [
        'padded ingressDeliveryId',
        async () => ({
          app: 'review',
          observationId: 12,
          tenantId: '11111111-1111-4111-8111-111111111111',
          ingressDeliveryId: ' dddddddd-dddd-4ddd-8ddd-dddddddddddd ',
        }),
      ],
    ];

    for (const [_label, resolveBinding] of contradictoryCases) {
      const sink = createBoundDeliveryStatusSink({
        resolveBinding: resolveBinding as DeliveryBindingResolver,
        writer: { record: writerRecord },
      });

      await expect(sink.record({ app: 'review', ...delivery(12, 502) })).rejects.toMatchObject({
        name: 'DeliveryReconciliationBindingError',
        code: 'contradictory_binding',
      });
    }

    expect(writerRecord).not.toHaveBeenCalled();
  });

  it('counts resolver errors inside observeDeliveriesWithCompleteness and continues', async () => {
    const fake = new IdempotentRecordingFake();
    const sink = createBoundDeliveryStatusSink({
      resolveBinding: async ({ observationId }) => {
        if (observationId === 1) throw new Error('resolver unavailable');
        return {
          app: 'review',
          observationId,
          tenantId: '11111111-1111-4111-8111-111111111111',
          ingressDeliveryId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        };
      },
      writer: fake,
    });

    const result = await observeDeliveriesWithCompleteness(
      async (app) =>
        app === 'review'
          ? { deliveries: [delivery(1, 500), delivery(2, 200)], complete: true }
          : { deliveries: [], complete: true },
      sink,
    );

    expect(result.review.recorded).toBe(1);
    expect(result.review.sinkFailed).toBe(1);
    expect(fake.get('review', 1)).toBeUndefined();
    expect(fake.get('review', 2)?.statusCode).toBe(200);
  });

  it('rejects conflicting replays while preserving the earlier record', async () => {
    const fake = new IdempotentRecordingFake();
    let currentBinding: DeliveryReconciliationBinding = {
      app: 'review',
      observationId: 50,
      tenantId: '11111111-1111-4111-8111-111111111111',
      ingressDeliveryId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
    };
    const sink = createBoundDeliveryStatusSink({
      resolveBinding: async () => currentBinding,
      writer: fake,
    });

    // First write succeeds; exact replay is idempotent.
    await sink.record({ app: 'review', ...delivery(50, 502) });
    await sink.record({ app: 'review', ...delivery(50, 502) });

    // Changed status code for the same app and observation ID throws.
    await expect(sink.record({ app: 'review', ...delivery(50, 200) })).rejects.toThrow(
      'Conflicting delivery status record',
    );

    // Changed tenant binding for the same observation ID throws.
    currentBinding = {
      ...currentBinding,
      tenantId: '22222222-2222-4222-8222-222222222222',
    };
    await expect(sink.record({ app: 'review', ...delivery(50, 502) })).rejects.toThrow(
      'Conflicting delivery status record',
    );

    expect(fake.values()).toEqual([
      {
        tenantId: '11111111-1111-4111-8111-111111111111',
        app: 'review',
        ingressDeliveryId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        observationId: 50,
        deliveredAt: '2026-01-01T00:00:00Z',
        statusCode: 502,
        redelivery: false,
      },
    ]);
  });

  it('recovers cleanly after a lost acknowledgement with an idempotent writer', async () => {
    const fake = new IdempotentRecordingFake();
    const sink = createBoundDeliveryStatusSink({
      resolveBinding: async ({ app, observationId }) => ({
        app,
        observationId,
        tenantId: '11111111-1111-4111-8111-111111111111',
        ingressDeliveryId: '99999999-9999-4999-8999-999999999999',
      }),
      writer: fake,
    });

    fake.failNextAck = true;
    const first = await observeDeliveriesWithCompleteness(
      async (app) =>
        app === 'review'
          ? { deliveries: [delivery(88, 503)], complete: true }
          : { deliveries: [], complete: true },
      sink,
    );
    expect(first.review.recorded).toBe(0);
    expect(first.review.sinkFailed).toBe(1);
    expect(fake.values()).toHaveLength(1);

    const retry = await observeDeliveriesWithCompleteness(
      async (app) =>
        app === 'review'
          ? { deliveries: [delivery(88, 503)], complete: true }
          : { deliveries: [], complete: true },
      sink,
    );
    expect(retry.review.recorded).toBe(1);
    expect(retry.review.sinkFailed).toBe(0);
    expect(fake.values()).toHaveLength(1);
  });

  it('rejects invalid observations before calling resolver or writer', async () => {
    const resolveBinding = vi.fn(async () => null);
    const writerRecord = vi.fn(async () => {});
    const sink = createBoundDeliveryStatusSink({
      resolveBinding,
      writer: { record: writerRecord },
    });

    const badObservations = [
      { app: 'other' as App, ...delivery(1, 200) },
      { app: 'review' as App, ...delivery(0, 200) },
      { app: 'review' as App, ...delivery(1.5, 200) },
      { app: 'review' as App, ...delivery(1, -1) },
      { app: 'review' as App, ...delivery(1, 600) },
      { app: 'review' as App, ...delivery(1, 200, { deliveredAt: '' }) },
    ];

    for (const bad of badObservations) {
      await expect(sink.record(bad)).rejects.toMatchObject({
        name: 'DeliveryReconciliationBindingError',
        code: 'invalid_observation',
      });
    }

    expect(resolveBinding).not.toHaveBeenCalled();
    expect(writerRecord).not.toHaveBeenCalled();
  });
});
