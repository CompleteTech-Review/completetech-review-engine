import { describe, expect, it } from 'vitest';
import {
  PROTOBUF_ENUM_DELTA_VERSION,
  diffProtobufEnums,
  type ProtobufEnum,
  type ProtobufEnumInventory,
  type ProtobufEnumValue,
} from '../src/protobuf-enum-delta.js';

const enumVal = (
  name: string,
  number: number,
  source?: { file: string; line: number },
): ProtobufEnumValue => (source ? { name, number, source } : { name, number });

const protoEnum = (
  fullName: string,
  values: ProtobufEnumValue[],
  extra: Partial<ProtobufEnum> = {},
): ProtobufEnum => ({
  fullName,
  values,
  ...extra,
});

const inventory = (
  enums: ProtobufEnum[],
  status: ProtobufEnumInventory['status'] = 'complete',
): ProtobufEnumInventory => ({ status, enums });

const diff = (before: unknown, after: unknown) => diffProtobufEnums({ before, after } as never);

describe('protobuf enum delta', () => {
  it('keeps two packages sharing a short enum name distinct', () => {
    const before = inventory([
      protoEnum('acme.v1.Status', [
        enumVal('STATUS_UNSPECIFIED', 0, { file: 'proto/acme/v1/status.proto', line: 5 }),
        enumVal('STATUS_ACTIVE', 1, { file: 'proto/acme/v1/status.proto', line: 6 }),
      ]),
      protoEnum('beta.v1.Status', [
        enumVal('STATUS_UNSPECIFIED', 0, { file: 'proto/beta/v1/status.proto', line: 4 }),
        enumVal('STATUS_ACTIVE', 1, { file: 'proto/beta/v1/status.proto', line: 5 }),
      ]),
    ]);
    const after = inventory([
      protoEnum('acme.v1.Status', [
        enumVal('STATUS_UNSPECIFIED', 0, { file: 'proto/acme/v1/status.proto', line: 5 }),
        enumVal('STATUS_ACTIVE', 2, { file: 'proto/acme/v1/status.proto', line: 6 }),
      ]),
      protoEnum('beta.v1.Status', [
        enumVal('STATUS_UNSPECIFIED', 0, { file: 'proto/beta/v1/status.proto', line: 4 }),
        enumVal('STATUS_ACTIVE', 1, { file: 'proto/beta/v1/status.proto', line: 5 }),
      ]),
    ]);

    const result = diff(before, after);
    expect(result.validatorVersion).toBe(PROTOBUF_ENUM_DELTA_VERSION);
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-enum-value-number',
        fullName: 'acme.v1.Status',
        valueName: 'STATUS_ACTIVE',
        beforeNumber: 1,
        afterNumber: 2,
        beforeSource: { file: 'proto/acme/v1/status.proto', line: 6 },
        afterSource: { file: 'proto/acme/v1/status.proto', line: 6 },
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.additions).toEqual([]);
  });

  it('reports removed names, reused numbers, and additions separately on retained enums', () => {
    const before = inventory([
      protoEnum('acme.v1.OrderState', [
        enumVal('ORDER_STATE_UNSPECIFIED', 0, { file: 'proto/order.proto', line: 4 }),
        enumVal('ORDER_STATE_PENDING', 1, { file: 'proto/order.proto', line: 5 }),
        enumVal('ORDER_STATE_LEGACY', 2, { file: 'proto/order.proto', line: 6 }),
      ]),
      protoEnum('acme.v1.RemovedOnly', [enumVal('REMOVED_ONLY_UNSPECIFIED', 0)]),
    ]);
    const after = inventory([
      protoEnum('acme.v1.OrderState', [
        enumVal('ORDER_STATE_UNSPECIFIED', 0, { file: 'proto/order.proto', line: 4 }),
        enumVal('ORDER_STATE_QUEUED', 1, { file: 'proto/order.proto', line: 5 }),
        enumVal('ORDER_STATE_ARCHIVED', 3, { file: 'proto/order.proto', line: 7 }),
      ]),
      protoEnum('acme.v1.AddedOnly', [enumVal('ADDED_ONLY_UNSPECIFIED', 0)]),
    ]);

    const result = diff(before, after);
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'removed-enum-value',
        fullName: 'acme.v1.OrderState',
        valueName: 'ORDER_STATE_LEGACY',
        number: 2,
        beforeSource: { file: 'proto/order.proto', line: 6 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'removed-enum-value',
        fullName: 'acme.v1.OrderState',
        valueName: 'ORDER_STATE_PENDING',
        number: 1,
        beforeSource: { file: 'proto/order.proto', line: 5 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'reused-enum-number',
        fullName: 'acme.v1.OrderState',
        number: 1,
        beforeValueName: 'ORDER_STATE_PENDING',
        afterValueName: 'ORDER_STATE_QUEUED',
        beforeSource: { file: 'proto/order.proto', line: 5 },
        afterSource: { file: 'proto/order.proto', line: 5 },
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.additions).toEqual([
      {
        fullName: 'acme.v1.OrderState',
        valueName: 'ORDER_STATE_ARCHIVED',
        number: 3,
        afterSource: { file: 'proto/order.proto', line: 7 },
        evidenceLevel: 'static_tool',
      },
      {
        fullName: 'acme.v1.OrderState',
        valueName: 'ORDER_STATE_QUEUED',
        number: 1,
        afterSource: { file: 'proto/order.proto', line: 5 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('handles multiple legitimate aliases without collapsing them', () => {
    const before = inventory([
      protoEnum('acme.v1.ResultCode', [
        enumVal('RESULT_UNKNOWN', 0),
        enumVal('RESULT_OK', 1),
        enumVal('RESULT_SUCCESS', 1),
        enumVal('RESULT_PASSED', 1),
      ]),
    ]);
    const after = inventory([
      protoEnum('acme.v1.ResultCode', [
        enumVal('RESULT_UNKNOWN', 0),
        enumVal('RESULT_OK', 1),
        enumVal('RESULT_SUCCESS', 1),
        enumVal('RESULT_PASSED', 1),
        enumVal('RESULT_ACCEPTED', 1),
      ]),
    ]);

    const result = diff(before, after);
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([]);
    expect(result.additions).toEqual([
      {
        fullName: 'acme.v1.ResultCode',
        valueName: 'RESULT_ACCEPTED',
        number: 1,
        evidenceLevel: 'static_tool',
      },
    ]);

    // Removing one alias while keeping the others reports only that removed name
    const afterDropOne = inventory([
      protoEnum('acme.v1.ResultCode', [
        enumVal('RESULT_UNKNOWN', 0),
        enumVal('RESULT_OK', 1),
        enumVal('RESULT_SUCCESS', 1),
      ]),
    ]);
    const dropResult = diff(before, afterDropOne);
    expect(dropResult.status).toBe('compared');
    expect(dropResult.diagnostics).toEqual([
      {
        code: 'removed-enum-value',
        fullName: 'acme.v1.ResultCode',
        valueName: 'RESULT_PASSED',
        number: 1,
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(dropResult.additions).toEqual([]);

    // Removing all aliases and reusing the number under a new name reports every vacated alias
    const afterReuse = inventory([
      protoEnum('acme.v1.ResultCode', [enumVal('RESULT_UNKNOWN', 0), enumVal('RESULT_NEW', 1)]),
    ]);
    const reuseResult = diff(before, afterReuse);
    expect(reuseResult.status).toBe('compared');
    expect(reuseResult.diagnostics).toEqual([
      {
        code: 'removed-enum-value',
        fullName: 'acme.v1.ResultCode',
        valueName: 'RESULT_OK',
        number: 1,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'removed-enum-value',
        fullName: 'acme.v1.ResultCode',
        valueName: 'RESULT_PASSED',
        number: 1,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'removed-enum-value',
        fullName: 'acme.v1.ResultCode',
        valueName: 'RESULT_SUCCESS',
        number: 1,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'reused-enum-number',
        fullName: 'acme.v1.ResultCode',
        number: 1,
        beforeValueName: 'RESULT_OK',
        afterValueName: 'RESULT_NEW',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'reused-enum-number',
        fullName: 'acme.v1.ResultCode',
        number: 1,
        beforeValueName: 'RESULT_PASSED',
        afterValueName: 'RESULT_NEW',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'reused-enum-number',
        fullName: 'acme.v1.ResultCode',
        number: 1,
        beforeValueName: 'RESULT_SUCCESS',
        afterValueName: 'RESULT_NEW',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('bounds reuse diagnostics and marks an oversized alias comparison inconclusive', () => {
    const before = inventory([
      protoEnum(
        'acme.v1.Aliases',
        Array.from({ length: 101 }, (_, i) => enumVal(`BEFORE_${i}`, 1)),
      ),
    ]);
    const after = inventory([
      protoEnum(
        'acme.v1.Aliases',
        Array.from({ length: 101 }, (_, i) => enumVal(`AFTER_${i}`, 1)),
      ),
    ]);

    const result = diff(before, after);
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.filter((d) => d.code === 'reused-enum-number')).toHaveLength(10_000);
    expect(result.diagnostics.at(-1)).toEqual({
      code: 'reuse-diagnostics-truncated',
      fullName: 'acme.v1.Aliases',
      evidenceLevel: 'static_tool',
    });
  });

  it('continues other enum comparisons after reuse diagnostics are truncated', () => {
    const before = inventory([
      protoEnum(
        'acme.v1.Aliases',
        Array.from({ length: 101 }, (_, i) => enumVal(`BEFORE_${i}`, 1)),
      ),
      protoEnum('acme.v1.Zeta', [enumVal('Z_OLD', 1), enumVal('Z_KEEP', 2)]),
    ]);
    const after = inventory([
      protoEnum(
        'acme.v1.Aliases',
        Array.from({ length: 101 }, (_, i) => enumVal(`AFTER_${i}`, 1)),
      ),
      protoEnum('acme.v1.Zeta', [enumVal('Z_KEEP', 2), enumVal('Z_NEW', 3)]),
    ]);

    const result = diff(before, after);
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toContainEqual({
      code: 'removed-enum-value',
      fullName: 'acme.v1.Zeta',
      valueName: 'Z_OLD',
      number: 1,
      evidenceLevel: 'static_tool',
    });
    expect(result.additions).toContainEqual({
      fullName: 'acme.v1.Zeta',
      valueName: 'Z_NEW',
      number: 3,
      evidenceLevel: 'static_tool',
    });
  });

  it('supports negative signed 32-bit enum values and normalizes -0 to 0', () => {
    const before = inventory([
      protoEnum('acme.v1.Offset', [
        enumVal('OFFSET_MIN', -2147483648),
        enumVal('OFFSET_NEG', -1),
        enumVal('OFFSET_ZERO', -0),
        enumVal('OFFSET_MAX', 2147483647),
      ]),
    ]);
    const after = inventory([
      protoEnum('acme.v1.Offset', [
        enumVal('OFFSET_MIN', -2147483648),
        enumVal('OFFSET_NEG', -2),
        enumVal('OFFSET_ZERO', 0),
        enumVal('OFFSET_MAX', 2147483647),
        enumVal('OFFSET_REPLACED', -1),
      ]),
    ]);

    const result = diff(before, after);
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-enum-value-number',
        fullName: 'acme.v1.Offset',
        valueName: 'OFFSET_NEG',
        beforeNumber: -1,
        afterNumber: -2,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'reused-enum-number',
        fullName: 'acme.v1.Offset',
        number: -1,
        beforeValueName: 'OFFSET_NEG',
        afterValueName: 'OFFSET_REPLACED',
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.additions).toEqual([
      {
        fullName: 'acme.v1.Offset',
        valueName: 'OFFSET_REPLACED',
        number: -1,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('produces identical deterministic output for reordered enums and names', () => {
    const beforeA = {
      status: 'complete',
      evidenceLevel: 'runtime_verified',
      releaseVersion: '2.0.0',
      enums: [
        {
          fullName: 'zeta.v1.Color',
          extra: 'ignored',
          values: [enumVal('COLOR_RED', 2), enumVal('COLOR_BLUE', 1)],
        },
        {
          fullName: 'alpha.v1.Mode',
          values: [enumVal('MODE_FAST', 1), enumVal('MODE_AUTO', 0)],
        },
      ],
    };
    const beforeB = inventory([
      protoEnum('alpha.v1.Mode', [enumVal('MODE_AUTO', 0), enumVal('MODE_FAST', 1)]),
      protoEnum('zeta.v1.Color', [enumVal('COLOR_BLUE', 1), enumVal('COLOR_RED', 2)]),
    ]);
    const after = inventory([
      protoEnum('zeta.v1.Color', [enumVal('COLOR_GREEN', 2), enumVal('COLOR_BLUE', 1)]),
      protoEnum('alpha.v1.Mode', [enumVal('MODE_FAST', 3)]),
    ]);

    const snapshot = structuredClone({ beforeA, after });
    const resA = diff(beforeA, after);
    const resB = diff(beforeB, after);
    expect(resA).toEqual(resB);
    expect({ beforeA, after }).toEqual(snapshot);
    expect(JSON.stringify(resA)).not.toContain('runtime_verified');
    expect(JSON.stringify(resA)).not.toContain('ignored');
    expect(JSON.stringify(resA)).not.toContain('releaseVersion');
  });

  it('preserves incomplete and unknown inventories as inconclusive and suppresses unsafe deltas', () => {
    const before = inventory([
      protoEnum('acme.v1.State', [enumVal('STATE_A', 0), enumVal('STATE_B', 1)]),
    ]);
    const afterIncomplete = inventory(
      [protoEnum('acme.v1.State', [enumVal('STATE_A', 2), enumVal('STATE_C', 1)])],
      'incomplete',
    );
    const res1 = diff(before, afterIncomplete);
    expect(res1.status).toBe('inconclusive');
    expect(res1.diagnostics).toEqual([
      { code: 'inventory-incomplete', side: 'after', evidenceLevel: 'static_tool' },
      {
        code: 'changed-enum-value-number',
        fullName: 'acme.v1.State',
        valueName: 'STATE_A',
        beforeNumber: 0,
        afterNumber: 2,
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(res1.additions).toEqual([
      {
        fullName: 'acme.v1.State',
        valueName: 'STATE_C',
        number: 1,
        evidenceLevel: 'static_tool',
      },
    ]);

    const beforeUnknown = inventory(
      [protoEnum('acme.v1.State', [enumVal('STATE_A', 0)])],
      'unknown',
    );
    const afterComplete = inventory([
      protoEnum('acme.v1.State', [enumVal('STATE_A', 0), enumVal('STATE_B', 1)]),
    ]);
    const res2 = diff(beforeUnknown, afterComplete);
    expect(res2.status).toBe('inconclusive');
    expect(res2.diagnostics).toEqual([
      { code: 'inventory-unknown', side: 'before', evidenceLevel: 'static_tool' },
    ]);
    expect(res2.additions).toEqual([]);
  });

  it('handles per-enum incomplete flags without masking directly observed number changes', () => {
    const before = inventory([
      protoEnum('acme.v1.Kind', [enumVal('KIND_A', 0), enumVal('KIND_B', 1)], {
        incomplete: false,
      }),
    ]);
    const after = inventory([
      protoEnum('acme.v1.Kind', [enumVal('KIND_A', 5), enumVal('KIND_C', 0)], { incomplete: true }),
    ]);

    const result = diff(before, after);
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'incomplete-enum',
        fullName: 'acme.v1.Kind',
        side: 'after',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-enum-value-number',
        fullName: 'acme.v1.Kind',
        valueName: 'KIND_A',
        beforeNumber: 0,
        afterNumber: 5,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'reused-enum-number',
        fullName: 'acme.v1.Kind',
        number: 0,
        beforeValueName: 'KIND_A',
        afterValueName: 'KIND_C',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('suppresses reuse inferred from an absent name in an incomplete baseline', () => {
    const beforeByInventory = inventory(
      [protoEnum('acme.v1.Kind', [enumVal('KIND_A', 1)])],
      'incomplete',
    );
    const beforeByEnum = inventory([
      protoEnum('acme.v1.Kind', [enumVal('KIND_A', 1)], { incomplete: true }),
    ]);
    const after = inventory([
      protoEnum('acme.v1.Kind', [enumVal('KIND_A', 2), enumVal('KIND_B', 1)]),
    ]);

    for (const before of [beforeByInventory, beforeByEnum]) {
      const result = diff(before, after);
      expect(result.status).toBe('inconclusive');
      expect(result.diagnostics).toContainEqual({
        code: 'changed-enum-value-number',
        fullName: 'acme.v1.Kind',
        valueName: 'KIND_A',
        beforeNumber: 1,
        afterNumber: 2,
        evidenceLevel: 'static_tool',
      });
      expect(
        result.diagnostics.some((diagnostic) => diagnostic.code === 'reused-enum-number'),
      ).toBe(false);
    }
  });

  it('rejects duplicate names, malformed numbers, bad sources, and oversized inputs without echoing them', () => {
    const badInputs: unknown[] = [
      null,
      {},
      { status: 'partial', enums: [] },
      inventory([protoEnum('acme.v1.Dup', [enumVal('A', 0), enumVal('A', 0)])]),
      inventory([protoEnum('acme.v1.Dup', [enumVal('A', 0), enumVal('A', 1)])]),
      inventory([protoEnum('acme.v1.Dup', []), protoEnum('acme.v1.Dup', [])]),
      inventory([protoEnum('.acme.v1.LeadingDot', [])]),
      inventory([protoEnum('acme.v1.Bad', [enumVal('BAD_FLOAT', 1.5)])]),
      inventory([protoEnum('acme.v1.Bad', [enumVal('BAD_NAN', Number.NaN)])]),
      inventory([protoEnum('acme.v1.Bad', [enumVal('BAD_INF', Number.POSITIVE_INFINITY)])]),
      inventory([protoEnum('acme.v1.Bad', [enumVal('BAD_LOW', -2147483649)])]),
      inventory([protoEnum('acme.v1.Bad', [enumVal('BAD_HIGH', 2147483648)])]),
      inventory([protoEnum('acme.v1.Bad', [enumVal('BAD_STR', '1' as unknown as number)])]),
      inventory([protoEnum('acme.v1.Bad', [enumVal('bad name', 0)])]),
      inventory([
        protoEnum('acme.v1.Bad', [enumVal('OK', 0, { file: '../secret.proto', line: 1 })]),
      ]),
      inventory([
        protoEnum('acme.v1.Bad', [enumVal('OK', 0, { file: 'proto/../secret.proto', line: 1 })]),
      ]),
      inventory([
        protoEnum('acme.v1.Bad', [enumVal('OK', 0, { file: '/abs/path.proto', line: 1 })]),
      ]),
      inventory([protoEnum('acme.v1.Bad', [enumVal('OK', 0, { file: 'ok.proto', line: 0 })])]),
      inventory(new Array(1) as ProtobufEnum[]),
      inventory(Array.from({ length: 1001 }, (_, i) => protoEnum(`acme.v1.E${i}`, []))),
      inventory([
        protoEnum(
          'acme.v1.TooManyValues',
          Array.from({ length: 10001 }, (_, i) => enumVal(`V_${i}`, i)),
        ),
      ]),
    ];

    for (const bad of badInputs) {
      expect(() => diff(bad, inventory([]))).toThrow('invalid normalized input');
    }
    expect(() => diff(null, null)).toThrow('invalid normalized input');
  });
});
