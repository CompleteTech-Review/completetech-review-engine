import { describe, expect, it } from 'vitest';
import {
  diffProtobufEnumPresence,
  type ProtobufEnumPresenceField,
  type ProtobufEnumPresenceFieldInventory,
  type ProtobufEnumPresenceMessage,
  type ProtobufEnumTypeInventory,
} from '../src/protobuf-enum-presence.js';

const field = (
  number: number,
  extra: Partial<ProtobufEnumPresenceField> = {},
): ProtobufEnumPresenceField => ({
  number,
  name: `field_${number}`,
  type: 'acme.v1.State',
  syntax: 'proto2',
  repeated: false,
  oneof: 'none',
  ...extra,
});
const message = (
  fullName: string,
  fields: ProtobufEnumPresenceField[],
  extra: Partial<ProtobufEnumPresenceMessage> = {},
): ProtobufEnumPresenceMessage => ({ fullName, fields, ...extra });
const inventory = (
  messages: ProtobufEnumPresenceMessage[],
  status: ProtobufEnumPresenceFieldInventory['status'] = 'complete',
): ProtobufEnumPresenceFieldInventory => ({ status, messages });
const enumTypes = (
  types = ['acme.v1.State'],
  status: ProtobufEnumTypeInventory['status'] = 'complete',
): ProtobufEnumTypeInventory => ({
  status,
  types: types.map((fullName) => ({ fullName })),
});
const diff = (
  before: ProtobufEnumPresenceFieldInventory,
  after: ProtobufEnumPresenceFieldInventory,
  beforeEnums = enumTypes(),
  afterEnums = enumTypes(),
) => diffProtobufEnumPresence({ before, after, beforeEnums, afterEnums });

describe('protobuf enum explicit presence delta', () => {
  it('reports loss on retained fields when one enum is used in several messages', () => {
    const result = diff(
      inventory([
        message('acme.v1.Request', [field(1, { source: { file: 'request.proto', line: 4 } })]),
        message('acme.v1.Response', [field(2, { syntax: 'proto3', oneof: 'synthetic_optional' })]),
      ]),
      inventory([
        message('acme.v1.Request', [
          field(1, {
            syntax: 'proto3',
            source: { file: 'request.proto', line: 8 },
          }),
        ]),
        message('acme.v1.Response', [field(2, { syntax: 'proto3', oneof: 'none' })]),
      ]),
    );
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      status: 'compared',
      diagnostics: [
        {
          code: 'lost-explicit-enum-presence',
          fullName: 'acme.v1.Request',
          fieldNumber: 1,
          fieldName: 'field_1',
          enumType: 'acme.v1.State',
          beforePresence: 'explicit',
          afterPresence: 'implicit',
          beforeSource: { file: 'request.proto', line: 4 },
          afterSource: { file: 'request.proto', line: 8 },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'lost-explicit-enum-presence',
          fullName: 'acme.v1.Response',
          fieldNumber: 2,
          fieldName: 'field_2',
          enumType: 'acme.v1.State',
          beforePresence: 'explicit',
          afterPresence: 'implicit',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('keeps implicit, optional, repeated, and stable real-oneof controls distinct', () => {
    const before = inventory([
      message('acme.Controls', [
        field(1, { syntax: 'proto3' }),
        field(2, { syntax: 'proto3', oneof: 'synthetic_optional' }),
        field(3, { syntax: 'proto3', oneof: 'real' }),
        field(4, { repeated: true }),
        field(5, { syntax: 'proto3', oneof: 'real' }),
        field(6, { syntax: 'proto3' }),
      ]),
    ]);
    const after = inventory([
      message('acme.Controls', [
        field(1, { syntax: 'proto3', oneof: 'synthetic_optional' }),
        field(2, { syntax: 'proto3', oneof: 'none' }),
        field(3, { syntax: 'proto3', oneof: 'real' }),
        field(4, { syntax: 'proto3', repeated: true }),
        field(5, { syntax: 'proto3', oneof: 'none' }),
        field(6, { syntax: 'proto3' }),
      ]),
    ]);
    expect(diff(before, after).diagnostics).toEqual([
      expect.objectContaining({
        code: 'lost-explicit-enum-presence',
        fullName: 'acme.Controls',
        fieldNumber: 2,
      }),
      expect.objectContaining({
        code: 'lost-explicit-enum-presence',
        fullName: 'acme.Controls',
        fieldNumber: 5,
      }),
    ]);
  });

  it('does not confuse a changed enum type or removed field with presence loss', () => {
    const before = inventory([message('acme.Request', [field(1), field(2), field(3)])]);
    const after = inventory([
      message('acme.Request', [
        field(1, { syntax: 'proto3', type: 'acme.v1.OtherState' }),
        field(2, { syntax: 'proto3' }),
      ]),
    ]);
    expect(
      diff(
        before,
        after,
        enumTypes(['acme.v1.State']),
        enumTypes(['acme.v1.State', 'acme.v1.OtherState']),
      ).diagnostics,
    ).toMatchObject([
      {
        code: 'lost-explicit-enum-presence',
        fullName: 'acme.Request',
        fieldNumber: 2,
      },
    ]);
  });

  it('marks unknown syntax, unresolved enum types, and incomplete inventories uncertain', () => {
    const unknownSyntax = diff(
      inventory([message('acme.Request', [field(1, { syntax: undefined })])]),
      inventory([message('acme.Request', [field(1, { syntax: 'proto3' })])]),
    );
    expect(unknownSyntax.status).toBe('inconclusive');
    expect(unknownSyntax.diagnostics).toEqual([
      {
        code: 'unavailable-syntax',
        fullName: 'acme.Request',
        side: 'before',
        fieldNumber: 1,
        evidenceLevel: 'static_tool',
      },
    ]);

    const unresolved = diff(
      inventory([message('acme.Request', [field(1)])]),
      inventory([message('acme.Request', [field(1, { syntax: 'proto3' })])]),
      enumTypes([]),
      enumTypes(),
    );
    expect(unresolved.status).toBe('inconclusive');
    expect(unresolved.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'unresolved-enum-type',
        fullName: 'acme.Request',
        fieldNumber: 1,
        side: 'before',
      }),
    );
    expect(unresolved.diagnostics.some((item) => item.code === 'lost-explicit-enum-presence')).toBe(
      false,
    );

    const incomplete = diff(
      inventory([message('acme.Request', [field(1)])]),
      inventory([message('acme.Request', [field(1, { syntax: 'proto3' })])]),
      enumTypes(['acme.v1.State'], 'incomplete'),
      enumTypes(),
    );
    expect(incomplete.status).toBe('inconclusive');
    expect(incomplete.diagnostics).toContainEqual({
      code: 'enum-inventory-incomplete',
      side: 'before',
      evidenceLevel: 'static_tool',
    });
    expect(incomplete.diagnostics.some((item) => item.code === 'lost-explicit-enum-presence')).toBe(
      false,
    );

    const unknownInventory = diff(
      inventory([message('acme.Request', [field(1)])]),
      inventory([message('acme.Request', [field(1, { syntax: 'proto3' })])], 'unknown'),
    );
    expect(unknownInventory.status).toBe('inconclusive');
    expect(unknownInventory.diagnostics).toContainEqual({
      code: 'inventory-unknown',
      side: 'after',
      evidenceLevel: 'static_tool',
    });
    expect(
      unknownInventory.diagnostics.some((item) => item.code === 'lost-explicit-enum-presence'),
    ).toBe(false);
  });

  it('ignores descriptor ordering and marks incomplete enum definitions uncertain', () => {
    const before = inventory([
      message('zeta.Msg', [field(2), field(1), field(4, { type: 'acme.v1.Other' })]),
      message('alpha.Msg', [field(3)]),
    ]);
    const after = inventory([
      message('alpha.Msg', [field(3, { syntax: 'proto3' })]),
      message('zeta.Msg', [
        field(1, { syntax: 'proto3' }),
        field(2, { syntax: 'proto3' }),
        field(4, { type: 'acme.v1.Other', syntax: 'proto3' }),
      ]),
    ]);
    const oldTypes: ProtobufEnumTypeInventory = {
      status: 'complete',
      types: [{ fullName: 'acme.v1.State' }, { fullName: 'acme.v1.Other', incomplete: true }],
    };
    const newTypes: ProtobufEnumTypeInventory = {
      status: 'complete',
      types: [{ fullName: 'acme.v1.Other', incomplete: true }, { fullName: 'acme.v1.State' }],
    };
    const result = diff(before, after, oldTypes, newTypes);
    expect(result.status).toBe('inconclusive');
    expect(
      result.diagnostics.map((item) => [
        item.code,
        'fullName' in item ? item.fullName : '',
        'fieldNumber' in item ? item.fieldNumber : 0,
      ]),
    ).toEqual([
      ['incomplete-enum', '', 0],
      ['incomplete-enum', '', 0],
      ['lost-explicit-enum-presence', 'alpha.Msg', 3],
      ['lost-explicit-enum-presence', 'zeta.Msg', 1],
      ['lost-explicit-enum-presence', 'zeta.Msg', 2],
    ]);
    expect(
      diff(
        inventory([...before.messages].reverse()),
        inventory([...after.messages].reverse()),
        { ...oldTypes, types: [...oldTypes.types].reverse() },
        { ...newTypes, types: [...newTypes.types].reverse() },
      ),
    ).toEqual(result);
  });
});
