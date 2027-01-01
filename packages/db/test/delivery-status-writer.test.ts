import { describe, expect, it, vi } from 'vitest';
import {
  createDeliveryStatusWriter,
  type BoundDeliveryStatusRecord,
  type TenantDatabase,
} from '../src/index.js';

const entry: BoundDeliveryStatusRecord = {
  tenantId: 'aaaaaaaa-0000-4000-8000-000000000001',
  app: 'review',
  ingressDeliveryId: 'known-ingress',
  observationId: 42,
  deliveredAt: '2026-01-01T00:00:00Z',
  statusCode: 0,
  redelivery: false,
};

function fixture() {
  const query = vi.fn().mockResolvedValue({ rowCount: 1 });
  const database: TenantDatabase = {
    transaction: async (_tenant, operation) => operation({ query }),
    close: async () => {},
  };
  const transaction = vi.spyOn(database, 'transaction');
  const mapStatus = vi.fn(() => 'missing' as const);
  const writer = createDeliveryStatusWriter(database, mapStatus);
  return { database, transaction, query, mapStatus, writer };
}

describe('delivery status writer', () => {
  it('requires an explicit mapping and rejects invalid or failed decisions before checkout', async () => {
    const { database, transaction } = fixture();
    // @ts-expect-error JavaScript callers cannot omit the policy either.
    expect(() => createDeliveryStatusWriter(database)).toThrow(TypeError);
    // @ts-expect-error Exercise an invalid runtime status.
    const invalid = createDeliveryStatusWriter(database, () => 'ok');
    await expect(invalid.record(entry)).rejects.toThrow(TypeError);
    const failed = createDeliveryStatusWriter(database, () => {
      throw new Error('no decision');
    });
    await expect(failed.record(entry)).rejects.toThrow();
    expect(transaction).not.toHaveBeenCalled();
  });

  it('rejects malformed projections before policy or database access', async () => {
    const { writer, mapStatus, transaction } = fixture();
    for (const bad of [
      null,
      Object.assign([], entry),
      { tenantId: 'tenant' },
      { tenantId: entry.tenantId.toUpperCase() },
      { tenantId: [entry.tenantId] },
      { app: 'other' },
      { ingressDeliveryId: '' },
      { ingressDeliveryId: ' padded' },
      { ingressDeliveryId: 'invalid\0text' },
      { ingressDeliveryId: 'invalid\ud800' },
      { ingressDeliveryId: 42 },
      { observationId: '42' },
      { observationId: 0 },
      { observationId: -1 },
      { observationId: 1.5 },
      { observationId: Number.MAX_SAFE_INTEGER + 1 },
      { deliveredAt: '' },
      { deliveredAt: entry.deliveredAt + ' ' },
      { deliveredAt: null },
      { statusCode: '200' },
      { statusCode: -1 },
      { statusCode: 600 },
      { statusCode: 200.5 },
      { statusCode: NaN },
      { redelivery: 1 },
    ]) {
      const input = bad === null || Array.isArray(bad) ? bad : { ...entry, ...bad };
      await expect(writer.record(input as BoundDeliveryStatusRecord)).rejects.toThrow(TypeError);
    }
    expect(mapStatus).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });

  it('reads each field once and isolates the SQL parameters from extras and mutation', async () => {
    const { database, transaction, query } = fixture();
    const reads = new Set<string>();
    const input = new Proxy(
      { ...entry, extra: 'discard' },
      {
        get(target, key, receiver) {
          if (typeof key !== 'string' || !(key in entry) || reads.has(key))
            throw new Error('unexpected read');
          reads.add(key);
          return Reflect.get(target, key, receiver);
        },
      },
    );
    const writer = createDeliveryStatusWriter(database, (projection) => {
      expect(projection).toEqual(entry);
      Object.assign(input, { app: 'planner', statusCode: 599 });
      return 'missing';
    });
    await writer.record(input);
    expect(transaction).toHaveBeenCalledWith(entry.tenantId, expect.any(Function));
    expect(query).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('DO NOTHING'), [
      entry.tenantId,
      'review',
      entry.ingressDeliveryId,
      'delivery-status:v1:review:42',
      'missing',
      JSON.stringify({
        observationId: 42,
        deliveredAt: entry.deliveredAt,
        statusCode: 0,
        redelivery: false,
      }),
    ]);
  });

  it('accepts either app and all four explicit statuses at the numeric bounds', async () => {
    const { database, query } = fixture();
    for (const status of ['pending', 'reconciled', 'missing', 'failed'] as const) {
      const writer = createDeliveryStatusWriter(database, () => status);
      await writer.record({
        ...entry,
        app: 'planner',
        observationId: Number.MAX_SAFE_INTEGER,
        statusCode: 599,
        redelivery: true,
      });
      expect(query).toHaveBeenLastCalledWith(
        expect.any(String),
        expect.arrayContaining(['delivery-status:v1:planner:9007199254740991', status]),
      );
    }
  });

  it('requires positive verification after a conflict and propagates a failed write', async () => {
    const { writer, query } = fixture();
    query.mockResolvedValueOnce({ rowCount: 0 }).mockResolvedValueOnce({ rowCount: 0 });
    await expect(writer.record(entry)).rejects.toThrow();
    query.mockResolvedValueOnce({ rowCount: 0 }).mockResolvedValueOnce({ rowCount: 1 });
    await expect(writer.record(entry)).resolves.toBeUndefined();
    query.mockRejectedValueOnce(new Error('unavailable'));
    await expect(writer.record(entry)).rejects.toThrow();
    expect(query).toHaveBeenCalledTimes(5);
  });
});
