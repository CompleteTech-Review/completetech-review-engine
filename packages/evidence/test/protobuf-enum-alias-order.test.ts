import { describe, expect, it } from 'vitest';
import {
  PROTOBUF_ENUM_ALIAS_ORDER_VERSION,
  diffProtobufEnumAliasOrder,
  type ProtobufEnumAliasEntry,
  type ProtobufEnumAliasOrderInventory,
  type ProtobufEnumAliasValue,
} from '../src/protobuf-enum-alias-order.js';

const aliasVal = (
  name: string,
  number: number,
  declarationOrder?: number,
  source?: { file: string; line: number },
): ProtobufEnumAliasValue => ({
  name,
  number,
  ...(declarationOrder !== undefined ? { declarationOrder } : {}),
  ...(source ? { source } : {}),
});

const protoEnum = (
  fullName: string,
  values: ProtobufEnumAliasValue[],
  extra: Partial<Omit<ProtobufEnumAliasEntry, 'fullName' | 'values'>> = {},
): ProtobufEnumAliasEntry => ({
  fullName,
  allowAlias: true,
  orderStatus: 'source_order',
  values,
  ...extra,
});

const inventory = (
  enums: ProtobufEnumAliasEntry[],
  status: ProtobufEnumAliasOrderInventory['status'] = 'complete',
): ProtobufEnumAliasOrderInventory => ({ status, enums });

const diff = (before: unknown, after: unknown) =>
  diffProtobufEnumAliasOrder({ before, after } as never);

describe('protobuf enum alias order', () => {
  it('detects swapping the first two aliases with unchanged membership and marks it wire compatible', () => {
    const before = inventory([
      protoEnum('acme.v1.ResultCode', [
        aliasVal('RESULT_UNKNOWN', 0, 0, { file: 'proto/result.proto', line: 5 }),
        aliasVal('RESULT_OK', 1, 1, { file: 'proto/result.proto', line: 6 }),
        aliasVal('RESULT_SUCCESS', 1, 2, { file: 'proto/result.proto', line: 7 }),
        aliasVal('RESULT_PASSED', 1, 3, { file: 'proto/result.proto', line: 8 }),
      ]),
    ]);
    const after = inventory([
      protoEnum('acme.v1.ResultCode', [
        aliasVal('RESULT_UNKNOWN', 0, 0, { file: 'proto/result.proto', line: 5 }),
        aliasVal('RESULT_SUCCESS', 1, 1, { file: 'proto/result.proto', line: 6 }),
        aliasVal('RESULT_OK', 1, 2, { file: 'proto/result.proto', line: 7 }),
        aliasVal('RESULT_PASSED', 1, 3, { file: 'proto/result.proto', line: 8 }),
      ]),
    ]);

    const result = diff(before, after);
    expect(result.validatorVersion).toBe(PROTOBUF_ENUM_ALIAS_ORDER_VERSION);
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'preferred-alias-name-changed',
        fullName: 'acme.v1.ResultCode',
        number: 1,
        beforePreferredName: 'RESULT_OK',
        afterPreferredName: 'RESULT_SUCCESS',
        aliases: ['RESULT_OK', 'RESULT_PASSED', 'RESULT_SUCCESS'],
        beforeSource: { file: 'proto/result.proto', line: 6 },
        afterSource: { file: 'proto/result.proto', line: 6 },
        wireCompatible: true,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores reordering secondary aliases only', () => {
    const before = inventory([
      protoEnum('acme.v1.ResultCode', [
        aliasVal('RESULT_OK', 1, 0),
        aliasVal('RESULT_SUCCESS', 1, 1),
        aliasVal('RESULT_PASSED', 1, 2),
      ]),
    ]);
    const after = inventory([
      protoEnum('acme.v1.ResultCode', [
        aliasVal('RESULT_OK', 1, 0),
        aliasVal('RESULT_PASSED', 1, 1),
        aliasVal('RESULT_SUCCESS', 1, 2),
      ]),
    ]);

    const result = diff(before, after);
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([]);
  });

  it('supports negative and zero values and normalizes -0 to 0', () => {
    const before = inventory([
      protoEnum('acme.v1.Offset', [
        aliasVal('OFFSET_NEG_A', -1, 0, { file: 'proto/offset.proto', line: 4 }),
        aliasVal('OFFSET_NEG_B', -1, 1, { file: 'proto/offset.proto', line: 5 }),
        aliasVal('OFFSET_ZERO_A', -0, 2, { file: 'proto/offset.proto', line: 6 }),
        aliasVal('OFFSET_ZERO_B', 0, 3, { file: 'proto/offset.proto', line: 7 }),
      ]),
    ]);
    const after = inventory([
      protoEnum('acme.v1.Offset', [
        aliasVal('OFFSET_NEG_B', -1, 0, { file: 'proto/offset.proto', line: 4 }),
        aliasVal('OFFSET_NEG_A', -1, 1, { file: 'proto/offset.proto', line: 5 }),
        aliasVal('OFFSET_ZERO_B', 0, 2, { file: 'proto/offset.proto', line: 6 }),
        aliasVal('OFFSET_ZERO_A', -0, 3, { file: 'proto/offset.proto', line: 7 }),
      ]),
    ]);

    const result = diff(before, after);
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'preferred-alias-name-changed',
        fullName: 'acme.v1.Offset',
        number: -1,
        beforePreferredName: 'OFFSET_NEG_A',
        afterPreferredName: 'OFFSET_NEG_B',
        aliases: ['OFFSET_NEG_A', 'OFFSET_NEG_B'],
        beforeSource: { file: 'proto/offset.proto', line: 4 },
        afterSource: { file: 'proto/offset.proto', line: 4 },
        wireCompatible: true,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'preferred-alias-name-changed',
        fullName: 'acme.v1.Offset',
        number: 0,
        beforePreferredName: 'OFFSET_ZERO_A',
        afterPreferredName: 'OFFSET_ZERO_B',
        aliases: ['OFFSET_ZERO_A', 'OFFSET_ZERO_B'],
        beforeSource: { file: 'proto/offset.proto', line: 6 },
        afterSource: { file: 'proto/offset.proto', line: 6 },
        wireCompatible: true,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('keeps enums with the same short name in different packages distinct', () => {
    const before = inventory([
      protoEnum('acme.v1.Status', [
        aliasVal('STATUS_OPEN', 1, 0, { file: 'proto/acme/status.proto', line: 5 }),
        aliasVal('STATUS_ACTIVE', 1, 1, { file: 'proto/acme/status.proto', line: 6 }),
      ]),
      protoEnum('beta.v1.Status', [
        aliasVal('STATUS_OPEN', 1, 0, { file: 'proto/beta/status.proto', line: 5 }),
        aliasVal('STATUS_ACTIVE', 1, 1, { file: 'proto/beta/status.proto', line: 6 }),
      ]),
    ]);
    const after = inventory([
      protoEnum('acme.v1.Status', [
        aliasVal('STATUS_ACTIVE', 1, 0, { file: 'proto/acme/status.proto', line: 5 }),
        aliasVal('STATUS_OPEN', 1, 1, { file: 'proto/acme/status.proto', line: 6 }),
      ]),
      protoEnum('beta.v1.Status', [
        aliasVal('STATUS_OPEN', 1, 0, { file: 'proto/beta/status.proto', line: 5 }),
        aliasVal('STATUS_ACTIVE', 1, 1, { file: 'proto/beta/status.proto', line: 6 }),
      ]),
    ]);

    const result = diff(before, after);
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'preferred-alias-name-changed',
        fullName: 'acme.v1.Status',
        number: 1,
        beforePreferredName: 'STATUS_OPEN',
        afterPreferredName: 'STATUS_ACTIVE',
        aliases: ['STATUS_ACTIVE', 'STATUS_OPEN'],
        beforeSource: { file: 'proto/acme/status.proto', line: 5 },
        afterSource: { file: 'proto/acme/status.proto', line: 5 },
        wireCompatible: true,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('does not emit a reorder diagnostic when an alias is removed or added', () => {
    const before = inventory([
      protoEnum('acme.v1.State', [
        aliasVal('STATE_A', 1, 0),
        aliasVal('STATE_B', 1, 1),
        aliasVal('STATE_C', 1, 2),
      ]),
    ]);
    const afterRemoved = inventory([
      protoEnum('acme.v1.State', [aliasVal('STATE_B', 1, 0), aliasVal('STATE_C', 1, 1)]),
    ]);
    const afterAdded = inventory([
      protoEnum('acme.v1.State', [
        aliasVal('STATE_D', 1, 0),
        aliasVal('STATE_A', 1, 1),
        aliasVal('STATE_B', 1, 2),
        aliasVal('STATE_C', 1, 3),
      ]),
    ]);

    expect(diff(before, afterRemoved)).toEqual({
      validatorVersion: PROTOBUF_ENUM_ALIAS_ORDER_VERSION,
      status: 'compared',
      diagnostics: [],
    });
    expect(diff(before, afterAdded)).toEqual({
      validatorVersion: PROTOBUF_ENUM_ALIAS_ORDER_VERSION,
      status: 'compared',
      diagnostics: [],
    });
  });

  it('skips enums that are not confirmed alias-enabled', () => {
    const unconfirmedBefore = inventory([
      {
        fullName: 'acme.v1.Code',
        orderStatus: 'source_order',
        values: [aliasVal('CODE_A', 1, 0), aliasVal('CODE_B', 1, 1)],
      },
    ]);
    const disabledBefore = inventory([
      protoEnum('acme.v1.Code', [aliasVal('CODE_A', 1, 0), aliasVal('CODE_B', 1, 1)], {
        allowAlias: false,
      }),
    ]);
    const after = inventory([
      protoEnum('acme.v1.Code', [aliasVal('CODE_B', 1, 0), aliasVal('CODE_A', 1, 1)]),
    ]);

    expect(diff(unconfirmedBefore, after).diagnostics).toEqual([]);
    expect(diff(disabledBefore, after).diagnostics).toEqual([]);
  });

  it('reports unavailable declaration order and incomplete inventories as inconclusive', () => {
    const unavailable = inventory([
      protoEnum('acme.v1.Code', [aliasVal('CODE_A', 1), aliasVal('CODE_B', 1)], {
        orderStatus: 'unavailable',
        source: { file: 'proto/code.proto', line: 3 },
      }),
    ]);
    const ordered = inventory([
      protoEnum('acme.v1.Code', [aliasVal('CODE_B', 1, 0), aliasVal('CODE_A', 1, 1)]),
    ]);

    const resUnavailable = diff(unavailable, ordered);
    expect(resUnavailable.status).toBe('inconclusive');
    expect(resUnavailable.diagnostics).toEqual([
      {
        code: 'declaration-order-unavailable',
        fullName: 'acme.v1.Code',
        side: 'before',
        source: { file: 'proto/code.proto', line: 3 },
        evidenceLevel: 'static_tool',
      },
    ]);

    const incompleteInv = inventory(
      [protoEnum('acme.v1.Code', [aliasVal('CODE_A', 1, 0), aliasVal('CODE_B', 1, 1)])],
      'incomplete',
    );
    const resIncomplete = diff(incompleteInv, ordered);
    expect(resIncomplete.status).toBe('inconclusive');
    expect(resIncomplete.diagnostics).toEqual([
      {
        code: 'inventory-incomplete',
        side: 'before',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('produces identical deterministic output regardless of input array order and ignores extra properties', () => {
    const beforeA = {
      status: 'complete',
      evidenceLevel: 'runtime_verified',
      enums: [
        protoEnum('acme.v1.Code', [
          aliasVal('CODE_B', 1, 1, { file: 'proto/code.proto', line: 6 }),
          aliasVal('CODE_A', 1, 0, { file: 'proto/code.proto', line: 5 }),
        ]),
      ],
    };
    const beforeB = inventory([
      protoEnum('acme.v1.Code', [
        aliasVal('CODE_A', 1, 0, { file: 'proto/code.proto', line: 5 }),
        aliasVal('CODE_B', 1, 1, { file: 'proto/code.proto', line: 6 }),
      ]),
    ]);
    const after = inventory([
      protoEnum('acme.v1.Code', [
        aliasVal('CODE_A', 1, 1, { file: 'proto/code.proto', line: 6 }),
        aliasVal('CODE_B', 1, 0, { file: 'proto/code.proto', line: 5 }),
      ]),
    ]);

    const snapshot = structuredClone({ beforeA, after });
    expect(diff(beforeA, after)).toEqual(diff(beforeB, after));
    expect({ beforeA, after }).toEqual(snapshot);
    expect(JSON.stringify(diff(beforeA, after))).not.toContain('runtime_verified');
  });

  it('rejects inconsistent order evidence and malformed inputs without echoing them', () => {
    const badInputs: unknown[] = [
      null,
      {},
      // Missing orderStatus
      inventory([
        {
          fullName: 'acme.v1.Bad',
          allowAlias: true,
          values: [aliasVal('A', 1, 0)],
        } as unknown as ProtobufEnumAliasEntry,
      ]),
      // Invalid orderStatus
      inventory([
        protoEnum('acme.v1.Bad', [aliasVal('A', 1, 0)], {
          orderStatus: 'estimated' as 'source_order',
        }),
      ]),
      // Missing declarationOrder when orderStatus is source_order
      inventory([protoEnum('acme.v1.Bad', [aliasVal('A', 1, 0), aliasVal('B', 1)])]),
      // declarationOrder present when orderStatus is unavailable
      inventory([
        protoEnum('acme.v1.Bad', [aliasVal('A', 1, 0)], {
          orderStatus: 'unavailable',
        }),
      ]),
      // Duplicate declarationOrder
      inventory([protoEnum('acme.v1.Bad', [aliasVal('A', 1, 0), aliasVal('B', 1, 0)])]),
      // Negative declarationOrder
      inventory([protoEnum('acme.v1.Bad', [aliasVal('A', 1, -1)])]),
      // Non-integer declarationOrder
      inventory([protoEnum('acme.v1.Bad', [aliasVal('A', 1, 1.5)])]),
      // Source line contradicts declarationOrder in the same file
      inventory([
        protoEnum('acme.v1.Bad', [
          aliasVal('A', 1, 0, { file: 'proto/bad.proto', line: 10 }),
          aliasVal('B', 1, 1, { file: 'proto/bad.proto', line: 5 }),
        ]),
      ]),
      // Bad source path traversal
      inventory([
        protoEnum('acme.v1.Bad', [aliasVal('A', 1, 0, { file: '../secret.proto', line: 1 })]),
      ]),
      // Out-of-range enum number
      inventory([protoEnum('acme.v1.Bad', [aliasVal('A', 2147483648, 0)])]),
      // Sparse array
      inventory(new Array(1) as ProtobufEnumAliasEntry[]),
    ];

    for (const bad of badInputs) {
      expect(() => diff(bad, inventory([]))).toThrow('invalid normalized input');
    }
    expect(() => diff(null, null)).toThrow('invalid normalized input');
  });
});
