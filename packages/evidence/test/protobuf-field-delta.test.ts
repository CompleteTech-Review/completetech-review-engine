import { describe, expect, it } from 'vitest';
import {
  PROTOBUF_FIELD_DELTA_VERSION,
  diffProtobufFields,
  type ProtobufField,
  type ProtobufInventory,
  type ProtobufMessage,
} from '../src/protobuf-field-delta.js';

const field = (
  number: number,
  name: string,
  type: string,
  source?: { file: string; line: number },
): ProtobufField => (source ? { number, name, type, source } : { number, name, type });

const message = (
  fullName: string,
  fields: ProtobufField[],
  extra: Partial<ProtobufMessage> = {},
): ProtobufMessage => ({
  fullName,
  fields,
  ...extra,
});

const inventory = (
  messages: ProtobufMessage[],
  status: ProtobufInventory['status'] = 'complete',
): ProtobufInventory => ({ status, messages });

const diff = (before: unknown, after: unknown) => diffProtobufFields({ before, after } as never);

describe('protobuf field delta', () => {
  it('matches nested message names and keeps identical field numbers distinct across packages', () => {
    const before = inventory([
      message('acme.v1.Order.LineItem', [
        field(1, 'sku', 'string', { file: 'proto/acme/v1/order.proto', line: 12 }),
        field(2, 'qty', 'int32', { file: 'proto/acme/v1/order.proto', line: 13 }),
      ]),
      message('beta.v1.Order.LineItem', [
        field(1, 'code', 'string', { file: 'proto/beta/v1/order.proto', line: 8 }),
      ]),
    ]);
    const after = inventory([
      message('acme.v1.Order.LineItem', [
        field(1, 'sku', 'string', { file: 'proto/acme/v1/order.proto', line: 12 }),
        field(2, 'qty', 'int64', { file: 'proto/acme/v1/order.proto', line: 14 }),
      ]),
      message('beta.v1.Order.LineItem', [
        field(1, 'code', 'string', { file: 'proto/beta/v1/order.proto', line: 8 }),
      ]),
    ]);

    const result = diff(before, after);
    expect(result.validatorVersion).toBe(PROTOBUF_FIELD_DELTA_VERSION);
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-field-type',
        fullName: 'acme.v1.Order.LineItem',
        fieldNumber: 2,
        beforeName: 'qty',
        afterName: 'qty',
        beforeType: 'int32',
        afterType: 'int64',
        beforeSource: { file: 'proto/acme/v1/order.proto', line: 13 },
        afterSource: { file: 'proto/acme/v1/order.proto', line: 14 },
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.additions).toEqual([]);
    expect(result.renames).toEqual([]);
  });

  it('reports removed fields and records additions separately on retained messages', () => {
    const before = inventory([
      message('acme.v1.Customer', [
        field(1, 'id', 'string', { file: 'proto/customer.proto', line: 4 }),
        field(2, 'email', 'string', { file: 'proto/customer.proto', line: 5 }),
      ]),
      message('acme.v1.RemovedOnly', [field(1, 'unused', 'string')]),
    ]);
    const after = inventory([
      message('acme.v1.Customer', [
        field(1, 'id', 'string', { file: 'proto/customer.proto', line: 4 }),
        field(3, 'contact_email', 'string', { file: 'proto/customer.proto', line: 6 }),
      ]),
      message('acme.v1.AddedOnly', [field(1, 'created', 'int64')]),
    ]);

    const result = diff(before, after);
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'removed-field',
        fullName: 'acme.v1.Customer',
        fieldNumber: 2,
        fieldName: 'email',
        fieldType: 'string',
        beforeSource: { file: 'proto/customer.proto', line: 5 },
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.additions).toEqual([
      {
        fullName: 'acme.v1.Customer',
        fieldNumber: 3,
        fieldName: 'contact_email',
        fieldType: 'string',
        afterSource: { file: 'proto/customer.proto', line: 6 },
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.renames).toEqual([]);
  });

  it('does not treat a name change alone as proof of wire incompatibility', () => {
    const before = inventory([
      message('acme.v1.Invoice', [
        field(1, 'amount', 'int64', { file: 'proto/invoice.proto', line: 10 }),
      ]),
    ]);
    const after = inventory([
      message('acme.v1.Invoice', [
        field(1, 'total_cents', 'int64', { file: 'proto/invoice.proto', line: 11 }),
      ]),
    ]);

    const result = diff(before, after);
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([]);
    expect(result.additions).toEqual([]);
    expect(result.renames).toEqual([
      {
        fullName: 'acme.v1.Invoice',
        fieldNumber: 1,
        beforeName: 'amount',
        afterName: 'total_cents',
        fieldType: 'int64',
        beforeSource: { file: 'proto/invoice.proto', line: 10 },
        afterSource: { file: 'proto/invoice.proto', line: 11 },
        wireIncompatible: false,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports field number reuse with a different declared type even when renamed', () => {
    const before = inventory([message('acme.v1.Event', [field(4, 'payload', 'string')])]);
    const after = inventory([message('acme.v1.Event', [field(4, 'payload_id', 'bytes')])]);

    const result = diff(before, after);
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-field-type',
        fullName: 'acme.v1.Event',
        fieldNumber: 4,
        beforeName: 'payload',
        afterName: 'payload_id',
        beforeType: 'string',
        afterType: 'bytes',
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.renames).toEqual([]);
  });

  it('distinguishes unknown and incomplete inventories and suppresses unsafe deltas', () => {
    const before = inventory([
      message('acme.v1.User', [field(1, 'id', 'string'), field(2, 'name', 'string')]),
    ]);
    const afterIncomplete = inventory(
      [message('acme.v1.User', [field(1, 'id', 'int64'), field(3, 'role', 'string')])],
      'incomplete',
    );
    const res1 = diff(before, afterIncomplete);
    expect(res1.status).toBe('inconclusive');
    expect(res1.diagnostics).toEqual([
      { code: 'inventory-incomplete', side: 'after', evidenceLevel: 'static_tool' },
      {
        code: 'changed-field-type',
        fullName: 'acme.v1.User',
        fieldNumber: 1,
        beforeName: 'id',
        afterName: 'id',
        beforeType: 'string',
        afterType: 'int64',
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(res1.additions).toEqual([
      {
        fullName: 'acme.v1.User',
        fieldNumber: 3,
        fieldName: 'role',
        fieldType: 'string',
        evidenceLevel: 'static_tool',
      },
    ]);

    const beforeUnknown = inventory(
      [message('acme.v1.User', [field(1, 'id', 'string')])],
      'unknown',
    );
    const afterComplete = inventory([
      message('acme.v1.User', [field(1, 'id', 'string'), field(2, 'email', 'string')]),
    ]);
    const res2 = diff(beforeUnknown, afterComplete);
    expect(res2.status).toBe('inconclusive');
    expect(res2.diagnostics).toEqual([
      { code: 'inventory-unknown', side: 'before', evidenceLevel: 'static_tool' },
    ]);
    expect(res2.additions).toEqual([]);
  });

  it('handles per-message incomplete flags without masking observed type changes', () => {
    const before = inventory([
      message('acme.v1.Order', [field(1, 'id', 'string'), field(2, 'status', 'string')], {
        incomplete: false,
      }),
    ]);
    const after = inventory([
      message('acme.v1.Order', [field(1, 'id', 'bytes')], { incomplete: true }),
    ]);

    const result = diff(before, after);
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'incomplete-message',
        fullName: 'acme.v1.Order',
        side: 'after',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-field-type',
        fullName: 'acme.v1.Order',
        fieldNumber: 1,
        beforeName: 'id',
        afterName: 'id',
        beforeType: 'string',
        afterType: 'bytes',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('produces identical output for reordered inventories and ignores untrusted fields', () => {
    const beforeA = {
      status: 'complete',
      evidenceLevel: 'runtime_verified',
      releaseVersion: '2.0.0',
      messages: [
        {
          fullName: 'zeta.v1.Msg',
          extra: 'secret-value',
          fields: [field(2, 'b', 'string'), field(1, 'a', 'int32')],
        },
        {
          fullName: 'alpha.v1.Msg',
          fields: [field(3, 'c', 'bool')],
        },
      ],
    };
    const beforeB = inventory([
      message('alpha.v1.Msg', [field(3, 'c', 'bool')]),
      message('zeta.v1.Msg', [field(1, 'a', 'int32'), field(2, 'b', 'string')]),
    ]);
    const after = inventory([
      message('zeta.v1.Msg', [field(1, 'a', 'int64')]),
      message('alpha.v1.Msg', []),
    ]);

    const snapshot = structuredClone({ beforeA, after });
    const resA = diff(beforeA, after);
    const resB = diff(beforeB, after);
    expect(resA).toEqual(resB);
    expect({ beforeA, after }).toEqual(snapshot);
    expect(JSON.stringify(resA)).not.toContain('runtime_verified');
    expect(JSON.stringify(resA)).not.toContain('secret-value');
    expect(JSON.stringify(resA)).not.toContain('releaseVersion');
  });

  it('rejects conflicting duplicate field numbers and malformed or oversized inputs without echoing them', () => {
    const badInputs: unknown[] = [
      null,
      {},
      { status: 'partial', messages: [] },
      inventory([message('acme.v1.Dup', [field(1, 'a', 'string'), field(1, 'b', 'int32')])]),
      inventory([message('acme.v1.Dup', [field(1, 'a', 'string'), field(1, 'a', 'string')])]),
      inventory([message('acme.v1.Dup', []), message('acme.v1.Dup', [])]),
      inventory([message('.acme.v1.LeadingDot', [])]),
      inventory([message('acme.v1.Bad', [field(0, 'zero', 'string')])]),
      inventory([message('acme.v1.Bad', [field(19000, 'reserved', 'string')])]),
      inventory([message('acme.v1.Bad', [field(536870912, 'too_high', 'string')])]),
      inventory([message('acme.v1.Bad', [field(1, 'bad name', 'string')])]),
      inventory([message('acme.v1.Bad', [field(1, 'ok', 'bad type!')])]),
      inventory([
        message('acme.v1.Bad', [field(1, 'ok', 'string', { file: '../secret.proto', line: 1 })]),
      ]),
      inventory([
        message('acme.v1.Bad', [field(1, 'ok', 'string', { file: '/abs/path.proto', line: 1 })]),
      ]),
      inventory([
        message('acme.v1.Bad', [field(1, 'ok', 'string', { file: 'ok.proto', line: 0 })]),
      ]),
      inventory(new Array(1) as ProtobufMessage[]),
      inventory(Array.from({ length: 1001 }, (_, i) => message(`acme.v1.M${i}`, []))),
      inventory([
        message(
          'acme.v1.TooManyFields',
          Array.from({ length: 10001 }, (_, i) => field(i + 1, `f${i}`, 'string')),
        ),
      ]),
    ];

    for (const bad of badInputs) {
      expect(() => diff(bad, inventory([]))).toThrow('invalid normalized input');
    }
    expect(() => diff(null, null)).toThrow('invalid normalized input');
  });
});
