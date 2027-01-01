import { describe, expect, it } from 'vitest';
import {
  PROTOBUF_ENUM_JSON_NAME_DRIFT_VERSION,
  diffProtobufEnumJsonNameDrift,
  type ProtobufEnumJsonNameEntry,
  type ProtobufEnumJsonNameInventory,
  type ProtobufEnumJsonNameValue,
} from '../src/protobuf-enum-json-name-drift.js';

const enumVal = (
  name: string,
  number: number,
  declarationOrder?: number,
  source?: { file: string; line: number },
): ProtobufEnumJsonNameValue => ({
  name,
  number,
  ...(declarationOrder !== undefined ? { declarationOrder } : {}),
  ...(source ? { source } : {}),
});

const protoEnum = (
  fullName: string,
  values: ProtobufEnumJsonNameValue[],
  extra: Partial<Omit<ProtobufEnumJsonNameEntry, 'fullName' | 'values'>> = {},
): ProtobufEnumJsonNameEntry => ({
  fullName,
  orderStatus: 'source_order',
  values,
  ...extra,
});

const inventory = (
  enums: ProtobufEnumJsonNameEntry[],
  status: ProtobufEnumJsonNameInventory['status'] = 'complete',
): ProtobufEnumJsonNameInventory => ({ status, enums });

const diff = (before: unknown, after: unknown, jsonSerialization: unknown = 'symbolic') =>
  diffProtobufEnumJsonNameDrift({ before, after, jsonSerialization } as never);

describe('protobuf enum JSON name drift', () => {
  it('detects a single-name rename on a retained enum number with source references', () => {
    const before = inventory([
      protoEnum('acme.v1.OrderStatus', [
        enumVal('ORDER_STATUS_UNSPECIFIED', 0, 0, { file: 'proto/order.proto', line: 10 }),
        enumVal('ORDER_STATUS_OPEN', 1, 1, { file: 'proto/order.proto', line: 11 }),
      ]),
    ]);
    const after = inventory([
      protoEnum('acme.v1.OrderStatus', [
        enumVal('ORDER_STATUS_UNSPECIFIED', 0, 0, { file: 'proto/order.proto', line: 10 }),
        enumVal('ORDER_STATUS_ACTIVE', 1, 1, { file: 'proto/order.proto', line: 11 }),
      ]),
    ]);

    const result = diff(before, after, 'symbolic');
    expect(result.validatorVersion).toBe(PROTOBUF_ENUM_JSON_NAME_DRIFT_VERSION);
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'canonical-json-name-renamed',
        fullName: 'acme.v1.OrderStatus',
        number: 1,
        beforeCanonicalName: 'ORDER_STATUS_OPEN',
        afterCanonicalName: 'ORDER_STATUS_ACTIVE',
        beforeSource: { file: 'proto/order.proto', line: 11 },
        afterSource: { file: 'proto/order.proto', line: 11 },
        wireCompatible: true,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('detects renaming the first alias while a second alias remains', () => {
    const before = inventory([
      protoEnum(
        'acme.v1.ResultCode',
        [
          enumVal('RESULT_UNKNOWN', 0, 0, { file: 'proto/result.proto', line: 5 }),
          enumVal('RESULT_OK', 1, 1, { file: 'proto/result.proto', line: 6 }),
          enumVal('RESULT_SUCCESS', 1, 2, { file: 'proto/result.proto', line: 7 }),
        ],
        { allowAlias: true },
      ),
    ]);
    const after = inventory([
      protoEnum(
        'acme.v1.ResultCode',
        [
          enumVal('RESULT_UNKNOWN', 0, 0, { file: 'proto/result.proto', line: 5 }),
          enumVal('RESULT_ACCEPTED', 1, 1, { file: 'proto/result.proto', line: 6 }),
          enumVal('RESULT_SUCCESS', 1, 2, { file: 'proto/result.proto', line: 7 }),
        ],
        { allowAlias: true },
      ),
    ]);

    const result = diff(before, after, 'symbolic');
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'canonical-json-name-renamed',
        fullName: 'acme.v1.ResultCode',
        number: 1,
        beforeCanonicalName: 'RESULT_OK',
        afterCanonicalName: 'RESULT_ACCEPTED',
        beforeSource: { file: 'proto/result.proto', line: 6 },
        afterSource: { file: 'proto/result.proto', line: 6 },
        wireCompatible: true,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores renaming a noncanonical alias', () => {
    const before = inventory([
      protoEnum(
        'acme.v1.ResultCode',
        [enumVal('RESULT_OK', 1, 0), enumVal('RESULT_SUCCESS', 1, 1)],
        { allowAlias: true },
      ),
    ]);
    const after = inventory([
      protoEnum('acme.v1.ResultCode', [enumVal('RESULT_OK', 1, 0), enumVal('RESULT_DONE', 1, 1)], {
        allowAlias: true,
      }),
    ]);

    const result = diff(before, after, 'symbolic');
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([]);
  });

  it('separates canonical rename from alias-only reordering', () => {
    const before = inventory([
      protoEnum(
        'acme.v1.ResultCode',
        [enumVal('RESULT_OK', 1, 0), enumVal('RESULT_SUCCESS', 1, 1)],
        { allowAlias: true },
      ),
    ]);
    const after = inventory([
      protoEnum(
        'acme.v1.ResultCode',
        [enumVal('RESULT_SUCCESS', 1, 0), enumVal('RESULT_OK', 1, 1)],
        { allowAlias: true },
      ),
    ]);

    const result = diff(before, after, 'symbolic');
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([]);
  });

  it('separates canonical rename from alias promotion by removal, number removal, and new numbers', () => {
    const before = inventory([
      protoEnum(
        'acme.v1.Mixed',
        [
          enumVal('MIXED_REMOVED', 1, 0),
          enumVal('MIXED_ALIAS_OLD', 2, 1),
          enumVal('MIXED_ALIAS_KEEP', 2, 2),
        ],
        { allowAlias: true },
      ),
    ]);
    const after = inventory([
      protoEnum('acme.v1.Mixed', [enumVal('MIXED_ALIAS_KEEP', 2, 0), enumVal('MIXED_NEW', 3, 1)], {
        allowAlias: true,
      }),
    ]);

    const result = diff(before, after, 'symbolic');
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([]);
  });

  it('separates canonical rename from reassignment and number reuse', () => {
    const before = inventory([protoEnum('acme.v1.State', [enumVal('STATE_OLD', 1, 0)])]);
    const after = inventory([
      protoEnum('acme.v1.State', [enumVal('STATE_NEW', 1, 0), enumVal('STATE_OLD', 2, 1)]),
    ]);

    const result = diff(before, after, 'symbolic');
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([]);
  });

  it('handles zero, negative-zero, and negative enum values deterministically', () => {
    const before = inventory([
      protoEnum('acme.v1.Signed', [
        enumVal('SIGNED_MIN_OLD', -2147483648, 0),
        enumVal('SIGNED_NEG_OLD', -5, 1),
        enumVal('SIGNED_ZERO_OLD', -0, 2),
      ]),
    ]);
    const after = inventory([
      protoEnum('acme.v1.Signed', [
        enumVal('SIGNED_MIN_NEW', -2147483648, 0),
        enumVal('SIGNED_NEG_NEW', -5, 1),
        enumVal('SIGNED_ZERO_NEW', 0, 2),
      ]),
    ]);

    const result = diff(before, after, 'symbolic');
    expect(result.status).toBe('compared');
    expect(
      result.diagnostics.map((d) => (d.code === 'canonical-json-name-renamed' ? d.number : null)),
    ).toEqual([-2147483648, -5, 0]);
  });

  it('suppresses canonical rename diagnostics when serialization is numeric', () => {
    const before = inventory([
      protoEnum('acme.v1.OrderStatus', [enumVal('ORDER_STATUS_OPEN', 1, 0)]),
    ]);
    const after = inventory([
      protoEnum('acme.v1.OrderStatus', [enumVal('ORDER_STATUS_ACTIVE', 1, 0)]),
    ]);

    const result = diff(before, after, 'numeric');
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([]);
  });

  it('returns inconclusive when JSON serialization is unknown', () => {
    const before = inventory([
      protoEnum('acme.v1.OrderStatus', [enumVal('ORDER_STATUS_OPEN', 1, 0)]),
    ]);
    const after = inventory([
      protoEnum('acme.v1.OrderStatus', [enumVal('ORDER_STATUS_ACTIVE', 1, 0)]),
    ]);

    const result = diff(before, after, 'unknown');
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'json-serialization-unconfirmed',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('keeps enums with the same short name in different packages separate', () => {
    const before = inventory([
      protoEnum('alpha.v1.Status', [enumVal('STATUS_OPEN', 1, 0)]),
      protoEnum('beta.v1.Status', [enumVal('STATUS_OLD', 1, 0)]),
    ]);
    const after = inventory([
      protoEnum('alpha.v1.Status', [enumVal('STATUS_OPEN', 1, 0)]),
      protoEnum('beta.v1.Status', [enumVal('STATUS_NEW', 1, 0)]),
    ]);

    const result = diff(before, after, 'symbolic');
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'canonical-json-name-renamed',
        fullName: 'beta.v1.Status',
        number: 1,
        beforeCanonicalName: 'STATUS_OLD',
        afterCanonicalName: 'STATUS_NEW',
        wireCompatible: true,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports inconclusive when declaration order is unavailable on either side', () => {
    const before = inventory([
      protoEnum('acme.v1.OrderStatus', [enumVal('ORDER_STATUS_OPEN', 1)], {
        orderStatus: 'unavailable',
        source: { file: 'proto/order.proto', line: 5 },
      }),
    ]);
    const after = inventory([
      protoEnum('acme.v1.OrderStatus', [enumVal('ORDER_STATUS_ACTIVE', 1, 0)]),
    ]);

    const result = diff(before, after, 'symbolic');
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'declaration-order-unavailable',
        fullName: 'acme.v1.OrderStatus',
        side: 'before',
        source: { file: 'proto/order.proto', line: 5 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports inconclusive for incomplete or unknown inventories and incomplete enums', () => {
    const before = inventory(
      [
        protoEnum('acme.v1.OrderStatus', [enumVal('ORDER_STATUS_OPEN', 1, 0)], {
          incomplete: true,
        }),
      ],
      'incomplete',
    );
    const after = inventory(
      [protoEnum('acme.v1.OrderStatus', [enumVal('ORDER_STATUS_ACTIVE', 1, 0)])],
      'unknown',
    );

    const result = diff(before, after, 'symbolic');
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      { code: 'inventory-unknown', side: 'after', evidenceLevel: 'static_tool' },
      { code: 'inventory-incomplete', side: 'before', evidenceLevel: 'static_tool' },
      {
        code: 'incomplete-enum',
        fullName: 'acme.v1.OrderStatus',
        side: 'before',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('rejects malformed inputs without echoing input values', () => {
    const bad = () => new Error('invalid normalized input');
    expect(() => diff(inventory([]), inventory([]), 'invalid')).toThrow(bad().message);
    expect(() =>
      diff(
        inventory([
          protoEnum('acme.v1.Bad', [enumVal('SECRET_TOKEN', 1, 0)], {
            orderStatus: 'unavailable',
          }),
        ]),
        inventory([]),
      ),
    ).toThrow(bad().message);
    expect(() =>
      diff(
        inventory([
          protoEnum('acme.v1.Bad', [
            enumVal('FIRST', 1, 0, { file: 'proto/bad.proto', line: 10 }),
            enumVal('SECOND', 2, 1, { file: 'proto/bad.proto', line: 9 }),
          ]),
        ]),
        inventory([]),
      ),
    ).toThrow(bad().message);
    expect(() =>
      diff(
        inventory([
          protoEnum('acme.v1.Bad', [enumVal('FIRST', 1, 0, { file: '../escape.proto', line: 1 })]),
        ]),
        inventory([]),
      ),
    ).toThrow(bad().message);
    expect(() =>
      diff(
        inventory([protoEnum('acme.v1.Bad', [enumVal('OUT_OF_RANGE', 2147483648, 0)])]),
        inventory([]),
      ),
    ).toThrow(bad().message);
    expect(() =>
      diff(
        inventory([
          protoEnum('acme.v1.Bad', [enumVal('DUP_ORDER_A', 1, 0), enumVal('DUP_ORDER_B', 2, 0)]),
        ]),
        inventory([]),
      ),
    ).toThrow(bad().message);
  });
});
