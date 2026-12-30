import { describe, expect, it } from 'vitest';
import {
  diffProtobufFieldPresence,
  type ProtobufPresenceField,
  type ProtobufPresenceInventory,
  type ProtobufPresenceMessage,
} from '../src/protobuf-field-presence.js';

const field = (
  number: number,
  extra: Partial<ProtobufPresenceField> = {},
): ProtobufPresenceField => ({
  number,
  name: `field_${number}`,
  type: 'int32',
  syntax: 'proto2',
  kind: 'scalar',
  repeated: false,
  oneof: 'none',
  ...extra,
});
const message = (
  fullName: string,
  fields: ProtobufPresenceField[],
  extra: Partial<ProtobufPresenceMessage> = {},
): ProtobufPresenceMessage => ({ fullName, fields, ...extra });
const inventory = (
  messages: ProtobufPresenceMessage[],
  status: ProtobufPresenceInventory['status'] = 'complete',
): ProtobufPresenceInventory => ({ status, messages });
const diff = (before: ProtobufPresenceInventory, after: ProtobufPresenceInventory) =>
  diffProtobufFieldPresence({ before, after });

describe('protobuf scalar field presence delta', () => {
  it('reports proto2 optional to proto3 implicit presence, including zero defaults', () => {
    const result = diff(
      inventory([
        message('acme.v1.Request', [field(1, { source: { file: 'request.proto', line: 4 } })]),
      ]),
      inventory([
        message('acme.v1.Request', [
          field(1, {
            name: 'renamed_count',
            syntax: 'proto3',
            source: { file: 'request.proto', line: 7 },
          }),
        ]),
      ]),
    );
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      status: 'compared',
      diagnostics: [
        {
          code: 'lost-explicit-scalar-presence',
          fullName: 'acme.v1.Request',
          fieldNumber: 1,
          fieldName: 'renamed_count',
          fieldType: 'int32',
          beforePresence: 'explicit',
          afterPresence: 'implicit',
          beforeSource: { file: 'request.proto', line: 4 },
          afterSource: { file: 'request.proto', line: 7 },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('distinguishes messages and oneof roles, and does not report stable explicit presence', () => {
    const before = inventory([
      message('acme.A', [
        field(1, { syntax: 'proto3', oneof: 'synthetic_optional' }),
        field(2, { kind: 'message', type: 'acme.Child', syntax: 'proto3' }),
        field(3, { syntax: 'proto3', oneof: 'real' }),
        field(4, { syntax: 'proto3', repeated: true }),
      ]),
    ]);
    const after = inventory([
      message('acme.A', [
        field(1, { name: 'renamed', syntax: 'proto3', oneof: 'synthetic_optional' }),
        field(2, { kind: 'message', type: 'acme.Child', syntax: 'proto3' }),
        field(3, { syntax: 'proto3', oneof: 'real' }),
        field(4, { syntax: 'proto3', repeated: true }),
      ]),
    ]);
    expect(diff(before, after).diagnostics).toEqual([]);
  });

  it('matches by fully qualified message and number', () => {
    const before = inventory([
      message('zeta.Msg', [field(1)]),
      message('alpha.Msg', [field(1, { syntax: 'proto3' })]),
    ]);
    const after = inventory([
      message('zeta.Msg', [field(1, { syntax: 'proto3' })]),
      message('alpha.Msg', [field(1, { syntax: 'proto3', oneof: 'synthetic_optional' })]),
    ]);
    expect(diff(before, after).diagnostics).toMatchObject([
      { code: 'lost-explicit-scalar-presence', fullName: 'zeta.Msg', fieldNumber: 1 },
    ]);
  });

  it('marks unavailable syntax and incomplete descriptor evidence inconclusive', () => {
    const unavailable = diff(
      inventory([message('acme.Msg', [field(1, { syntax: undefined })])]),
      inventory([message('acme.Msg', [field(1, { syntax: 'proto3' })])]),
    );
    expect(unavailable.status).toBe('inconclusive');
    expect(unavailable.diagnostics).toEqual([
      {
        code: 'unavailable-syntax',
        fullName: 'acme.Msg',
        side: 'before',
        fieldNumber: 1,
        evidenceLevel: 'static_tool',
      },
    ]);
    const incomplete = diff(
      inventory([message('acme.Msg', [field(1)], { incomplete: true })]),
      inventory([message('acme.Msg', [field(1, { syntax: 'proto3' })])]),
    );
    expect(incomplete.status).toBe('inconclusive');
    expect(incomplete.diagnostics.map((item) => item.code)).toEqual(['incomplete-message']);
  });

  it('reports inventory uncertainty and rejects duplicate field numbers', () => {
    expect(diff(inventory([]), inventory([], 'unknown'))).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inventory-unknown', side: 'after' }],
    });
    expect(() =>
      diff(
        inventory([message('acme.Msg', [field(1), field(1)])]),
        inventory([message('acme.Msg', [])]),
      ),
    ).toThrow('invalid normalized input');
  });
});
