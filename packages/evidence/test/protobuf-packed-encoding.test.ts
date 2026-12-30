import { describe, expect, it } from 'vitest';
import {
  diffProtobufPackedEncoding,
  type ProtobufPackedField,
  type ProtobufPackedInventory,
  type ProtobufPackedMessage,
} from '../src/protobuf-packed-encoding.js';

const field = (number: number, extra: Partial<ProtobufPackedField> = {}): ProtobufPackedField => ({
  number,
  name: `field_${number}`,
  type: 'int32',
  kind: 'scalar',
  cardinality: 'repeated',
  effectivePacking: 'packed',
  ...extra,
});
const message = (
  fullName: string,
  fields: ProtobufPackedField[],
  extra: Partial<ProtobufPackedMessage> = {},
): ProtobufPackedMessage => ({ fullName, fields, ...extra });
const inventory = (
  messages: ProtobufPackedMessage[],
  status: ProtobufPackedInventory['status'] = 'complete',
): ProtobufPackedInventory => ({ status, messages });
const diff = (before: ProtobufPackedInventory, after: ProtobufPackedInventory) =>
  diffProtobufPackedEncoding({ before, after });

describe('protobuf packed encoding delta', () => {
  it('reports effective packed setting changes in either direction with sources', () => {
    const before = inventory([
      message('acme.v1.Batch.Item', [
        field(2, { effectivePacking: 'unpacked', source: { file: 'batch.proto', line: 8 } }),
        field(1, { source: { file: 'batch.proto', line: 7 } }),
      ]),
    ]);
    const after = inventory([
      message('acme.v1.Batch.Item', [
        field(1, { effectivePacking: 'unpacked', source: { file: 'batch.proto', line: 17 } }),
        field(2, { source: { file: 'batch.proto', line: 18 } }),
      ]),
    ]);
    expect(diff(before, after).diagnostics).toEqual([
      {
        code: 'changed-effective-packing',
        fullName: 'acme.v1.Batch.Item',
        fieldNumber: 1,
        fieldName: 'field_1',
        beforePacking: 'packed',
        afterPacking: 'unpacked',
        beforeSource: { file: 'batch.proto', line: 7 },
        afterSource: { file: 'batch.proto', line: 17 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-effective-packing',
        fullName: 'acme.v1.Batch.Item',
        fieldNumber: 2,
        fieldName: 'field_2',
        beforePacking: 'unpacked',
        afterPacking: 'packed',
        beforeSource: { file: 'batch.proto', line: 8 },
        afterSource: { file: 'batch.proto', line: 18 },
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(diff(before, after).diagnostics[0]).not.toHaveProperty('wireIncompatible');
  });

  it('treats inherited and explicit equivalent effective settings as unchanged', () => {
    const before = inventory([message('acme.Msg', [field(1, { effectivePacking: 'packed' })])]);
    const after = inventory([message('acme.Msg', [field(1, { effectivePacking: 'packed' })])]);
    expect(diff(before, after).diagnostics).toEqual([]);
  });

  it('matches by full message name and field number regardless of names and order', () => {
    const before = inventory([
      message('z.Msg', [field(1, { effectivePacking: 'packed' })]),
      message('a.Msg', [field(1, { effectivePacking: 'packed' })]),
    ]);
    const after = inventory([
      message('z.Msg', [field(1, { effectivePacking: 'unpacked', name: 'renamed' })]),
      message('a.Msg', [field(1, { effectivePacking: 'unpacked' })]),
    ]);
    expect(
      diff(before, after)
        .diagnostics.filter((d) => d.code === 'changed-effective-packing')
        .map((d) => [d.fullName, d.fieldNumber]),
    ).toEqual([
      ['a.Msg', 1],
      ['z.Msg', 1],
    ]);
  });

  it('excludes non repeated, string, message, map and simultaneous type changes', () => {
    const before = inventory([
      message('acme.Msg', [
        field(1, { type: 'string' }),
        field(2, { kind: 'message', type: 'acme.Child' }),
        field(3, { cardinality: 'singular' }),
        field(4, { mapEntry: true }),
        field(5, { type: 'int32' }),
      ]),
    ]);
    const after = inventory([
      message('acme.Msg', [
        field(1, { type: 'string', effectivePacking: 'unpacked' }),
        field(2, { kind: 'message', type: 'acme.Child', effectivePacking: 'unpacked' }),
        field(3, { cardinality: 'singular', effectivePacking: 'unpacked' }),
        field(4, { mapEntry: true, effectivePacking: 'unpacked' }),
        field(5, { type: 'int64', effectivePacking: 'unpacked' }),
      ]),
    ]);
    expect(diff(before, after).diagnostics).toEqual([]);
  });

  it('marks unknown effective settings inconclusive only for otherwise comparable fields', () => {
    const before = inventory([message('acme.Msg', [field(1, { effectivePacking: 'unknown' })])]);
    const after = inventory([message('acme.Msg', [field(1)])]);
    expect(diff(before, after)).toMatchObject({
      status: 'inconclusive',
      diagnostics: [
        { code: 'effective-packing-unknown', fullName: 'acme.Msg', fieldNumber: 1, side: 'before' },
      ],
    });
  });

  it('propagates incomplete inventories and messages while keeping observed changes', () => {
    const before = inventory([message('acme.Msg', [field(1)])]);
    const after = inventory(
      [message('acme.Msg', [field(1, { effectivePacking: 'unpacked' })], { incomplete: true })],
      'incomplete',
    );
    expect(diff(before, after)).toMatchObject({
      status: 'inconclusive',
      diagnostics: [
        { code: 'inventory-incomplete', side: 'after' },
        { code: 'incomplete-message', fullName: 'acme.Msg', side: 'after' },
        { code: 'changed-effective-packing', fieldNumber: 1 },
      ],
    });
  });

  it('rejects duplicate identities, missing effective settings and resource limit violations', () => {
    expect(() =>
      diff(inventory([message('acme.Msg', [field(1), field(1)])]), inventory([])),
    ).toThrow('invalid normalized input');
    const missingSetting = {
      ...field(1),
      effectivePacking: undefined,
    } as unknown as ProtobufPackedField;
    expect(() => diff(inventory([message('acme.Msg', [missingSetting])]), inventory([]))).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      diff(
        inventory([message('acme.Msg', [field(1)])]),
        inventory(Array(1001).fill(message('x.Msg', []))),
      ),
    ).toThrow('invalid normalized input');
  });
});
