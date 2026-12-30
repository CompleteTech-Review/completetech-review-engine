import { describe, expect, it } from 'vitest';
import {
  diffProtobufFieldRenumbering,
  type ProtobufRenumberingField,
  type ProtobufRenumberingInventory,
  type ProtobufRenumberingMessage,
} from '../src/protobuf-field-renumbering.js';

const field = (
  number: number,
  name: string,
  type = 'string',
  source?: { file: string; line: number },
): ProtobufRenumberingField => (source ? { number, name, type, source } : { number, name, type });

const message = (
  fullName: string,
  fields: ProtobufRenumberingField[],
  extra: Partial<ProtobufRenumberingMessage> = {},
): ProtobufRenumberingMessage => ({ fullName, fields, ...extra });

const inventory = (
  messages: ProtobufRenumberingMessage[],
  status: ProtobufRenumberingInventory['status'] = 'complete',
): ProtobufRenumberingInventory => ({ status, messages });

const diff = (before: unknown, after: unknown) =>
  diffProtobufFieldRenumbering({ before, after } as never);

describe('protobuf field renumbering', () => {
  it('recognizes a two-field swap even when the field types are identical', () => {
    const result = diff(
      inventory([message('acme.v1.Item', [field(1, 'first'), field(2, 'second')])]),
      inventory([message('acme.v1.Item', [field(2, 'first'), field(1, 'second')])]),
    );

    expect(result.status).toBe('compared');
    expect(result.renumberings).toEqual([
      {
        kind: 'swap',
        fullName: 'acme.v1.Item',
        fieldName: 'first',
        beforeType: 'string',
        afterType: 'string',
        beforeNumber: 1,
        afterNumber: 2,
        evidenceLevel: 'static_tool',
      },
      {
        kind: 'swap',
        fullName: 'acme.v1.Item',
        fieldName: 'second',
        beforeType: 'string',
        afterType: 'string',
        beforeNumber: 2,
        afterNumber: 1,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('retains both numbers and source locations for a move to an unused number', () => {
    const result = diff(
      inventory([
        message('acme.v1.Item', [field(4, 'id', 'int64', { file: 'proto/item.proto', line: 7 })]),
      ]),
      inventory([
        message('acme.v1.Item', [field(9, 'id', 'int64', { file: 'proto/item.proto', line: 12 })]),
      ]),
    );

    expect(result.renumberings).toEqual([
      {
        kind: 'renumbered',
        fullName: 'acme.v1.Item',
        fieldName: 'id',
        beforeType: 'int64',
        afterType: 'int64',
        beforeNumber: 4,
        afterNumber: 9,
        beforeSource: { file: 'proto/item.proto', line: 7 },
        afterSource: { file: 'proto/item.proto', line: 12 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('does not infer renumbering from pure name changes', () => {
    const result = diff(
      inventory([message('acme.v1.Item', [field(1, 'old_name')])]),
      inventory([message('acme.v1.Item', [field(1, 'new_name')])]),
    );
    expect(result.renumberings).toEqual([]);
  });

  it('matches fully qualified messages with the same short name independently', () => {
    const result = diff(
      inventory([
        message('acme.v1.Item', [field(1, 'id')]),
        message('beta.v1.Item', [field(1, 'id')]),
      ]),
      inventory([
        message('beta.v1.Item', [field(3, 'id')]),
        message('acme.v1.Item', [field(2, 'id')]),
      ]),
    );
    expect(
      result.renumberings.map(({ fullName, beforeNumber, afterNumber }) => [
        fullName,
        beforeNumber,
        afterNumber,
      ]),
    ).toEqual([
      ['acme.v1.Item', 1, 2],
      ['beta.v1.Item', 1, 3],
    ]);
  });

  it('is order independent and leaves incomplete comparisons inconclusive', () => {
    const before = inventory([
      message('zeta.v1.Item', [field(1, 'id')]),
      message('acme.v1.Item', [field(2, 'id')]),
    ]);
    const afterA = inventory([
      message('zeta.v1.Item', [field(4, 'id')]),
      message('acme.v1.Item', [field(3, 'id')]),
    ]);
    const afterB = inventory([...afterA.messages].reverse());
    expect(diff(before, afterA)).toEqual(diff(inventory([...before.messages].reverse()), afterB));
    expect(diff(before, inventory([...afterA.messages], 'incomplete')).status).toBe('inconclusive');
  });

  it('rejects duplicate field names and duplicate field numbers within a message', () => {
    expect(() =>
      diff(inventory([message('acme.v1.Item', [field(1, 'id'), field(2, 'id')])]), inventory([])),
    ).toThrow('invalid normalized input');
    expect(() =>
      diff(
        inventory([message('acme.v1.Item', [field(1, 'id'), field(1, 'other')])]),
        inventory([]),
      ),
    ).toThrow('invalid normalized input');
  });
});
