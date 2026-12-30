import { describe, expect, it } from 'vitest';
import {
  diffProtobufNumberReservations,
  type ProtobufNumberInventory,
  type ProtobufNumberMessage,
} from '../src/protobuf-number-reservations.js';

const message = (
  fullName: string,
  extra: Partial<ProtobufNumberMessage> = {},
): ProtobufNumberMessage => ({
  fullName,
  fields: [],
  reserved: [],
  ...extra,
});
const inventory = (
  messages: ProtobufNumberMessage[],
  status: ProtobufNumberInventory['status'] = 'complete',
): ProtobufNumberInventory => ({ status, messages });
const diff = (before: ProtobufNumberInventory, after: ProtobufNumberInventory) =>
  diffProtobufNumberReservations({ before, after });

describe('protobuf reserved field numbers', () => {
  it('reports singleton reservations with base and head source coordinates', () => {
    expect(
      diff(
        inventory([
          message('acme.v1.Record', {
            reserved: [{ start: 7, end: 7, source: { file: 'record.proto', line: 3 } }],
          }),
        ]),
        inventory([
          message('acme.v1.Record', {
            fields: [{ number: 7, source: { file: 'record.proto', line: 9 } }],
          }),
        ]),
      ).diagnostics,
    ).toEqual([
      {
        code: 'reused-reserved-field-number',
        fullName: 'acme.v1.Record',
        fieldNumber: 7,
        reservationSource: { file: 'record.proto', line: 3 },
        fieldSource: { file: 'record.proto', line: 9 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('checks very wide inclusive intervals and both endpoints without expanding them', () => {
    const before = inventory([message('acme.Wide', { reserved: [{ start: 1, end: 536870911 }] })]);
    const after = inventory([
      message('acme.Wide', { fields: [{ number: 1 }, { number: 536870911 }] }),
    ]);
    expect(
      diff(before, after).diagnostics.map((item) => 'fieldNumber' in item && item.fieldNumber),
    ).toEqual([1, 536870911]);
  });

  it('honors adjacent intervals, ignores unreserved additions and scopes by message name', () => {
    const result = diff(
      inventory([
        message('acme.One', {
          reserved: [
            { start: 4, end: 5 },
            { start: 6, end: 8 },
          ],
        }),
        message('acme.Two', { reserved: [{ start: 4, end: 8 }] }),
      ]),
      inventory([
        message('acme.One', { fields: [{ number: 5 }, { number: 6 }, { number: 9 }] }),
        message('acme.Two', { fields: [{ number: 9 }] }),
        message('acme.New', { fields: [{ number: 5 }] }),
      ]),
    );
    expect(
      result.diagnostics
        .filter((item) => item.code === 'reused-reserved-field-number')
        .map((item) => [item.fullName, item.fieldNumber]),
    ).toEqual([
      ['acme.One', 5],
      ['acme.One', 6],
    ]);
  });

  it('rejects malformed or unsorted intervals and duplicate fields', () => {
    for (const reserved of [
      [{ start: 0, end: 1 }],
      [{ start: 4, end: 3 }],
      [{ start: 1.5, end: 2 }],
      [
        { start: 1, end: 2 },
        { start: 2, end: 3 },
      ],
      [
        { start: 4, end: 5 },
        { start: 1, end: 2 },
      ],
    ]) {
      expect(() => diff(inventory([message('acme.Bad', { reserved })]), inventory([]))).toThrow(
        'invalid normalized input',
      );
    }
    expect(() =>
      diff(
        inventory([]),
        inventory([message('acme.Bad', { fields: [{ number: 3 }, { number: 3 }] })]),
      ),
    ).toThrow('invalid normalized input');
  });

  it('marks incomplete inventories and retained messages inconclusive', () => {
    expect(
      diff(
        inventory([message('acme.Record', { reserved: [{ start: 2, end: 2 }] })], 'incomplete'),
        inventory([message('acme.Record', { fields: [{ number: 2 }], incomplete: true })]),
      ),
    ).toMatchObject({
      status: 'inconclusive',
      diagnostics: [
        { code: 'inventory-incomplete', side: 'before' },
        { code: 'incomplete-message', fullName: 'acme.Record', side: 'after' },
        { code: 'reused-reserved-field-number', fieldNumber: 2 },
      ],
    });
  });
});
