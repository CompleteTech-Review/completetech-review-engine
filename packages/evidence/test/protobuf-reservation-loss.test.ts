import { describe, expect, it } from 'vitest';
import {
  diffProtobufReservationLoss,
  type ProtobufReservationLossInventory,
  type ProtobufReservationLossMessage,
} from '../src/protobuf-reservation-loss.js';

const message = (
  fullName: string,
  extra: Partial<ProtobufReservationLossMessage> = {},
): ProtobufReservationLossMessage => ({ fullName, fields: [], reserved: [], ...extra });
const inventory = (
  messages: ProtobufReservationLossMessage[],
  status: ProtobufReservationLossInventory['status'] = 'complete',
): ProtobufReservationLossInventory => ({ status, messages });
const diff = (before: ProtobufReservationLossInventory, after: ProtobufReservationLossInventory) =>
  diffProtobufReservationLoss({ before, after });
const base = (start: number, end: number, file = 'proto/item.proto', line = 4) => ({
  start,
  end,
  source: { file, line },
});

describe('protobuf reservation loss', () => {
  it('reports removed intervals and splits around retained reservations', () => {
    const result = diff(
      inventory([message('acme.Item', { reserved: [base(1, 20)] })]),
      inventory([message('acme.Item', { reserved: [base(5, 8), base(13, 16)] })]),
    );
    expect(result.losses).toEqual([
      {
        fullName: 'acme.Item',
        start: 1,
        end: 4,
        historicalSource: { file: 'proto/item.proto', line: 4 },
        evidenceLevel: 'static_tool',
      },
      {
        fullName: 'acme.Item',
        start: 9,
        end: 12,
        historicalSource: { file: 'proto/item.proto', line: 4 },
        evidenceLevel: 'static_tool',
      },
      {
        fullName: 'acme.Item',
        start: 17,
        end: 20,
        historicalSource: { file: 'proto/item.proto', line: 4 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('merges adjacent uncovered ranges with the same historical source', () => {
    expect(
      diff(
        inventory([message('acme.Item', { reserved: [base(1, 3), base(4, 7)] })]),
        inventory([message('acme.Item')]),
      ).losses,
    ).toEqual([
      {
        fullName: 'acme.Item',
        start: 1,
        end: 7,
        historicalSource: { file: 'proto/item.proto', line: 4 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('does not report unchanged ranges, and omits messages removed entirely', () => {
    expect(
      diff(
        inventory([
          message('acme.Kept', { reserved: [base(1, 10)] }),
          message('acme.Gone', { reserved: [base(30, 40)] }),
        ]),
        inventory([message('acme.Kept', { reserved: [base(1, 10)] })]),
      ).losses,
    ).toEqual([]);
  });

  it('subtracts actual field reuse from removed reservations', () => {
    const result = diff(
      inventory([message('acme.Item', { reserved: [base(1, 10)] })]),
      inventory([
        message('acme.Item', { fields: [{ number: 4 }], reserved: [base(1, 3), base(8, 10)] }),
      ]),
    );
    expect(result.losses.map(({ start, end }) => [start, end])).toEqual([[5, 7]]);
    expect(result.reusedReservedNumbers).toEqual([
      {
        fullName: 'acme.Item',
        fieldNumber: 4,
        historicalSource: { file: 'proto/item.proto', line: 4 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('handles protobuf maximum ranges without enumerating numbers', () => {
    const result = diff(
      inventory([message('acme.Wide', { reserved: [base(1, 536870911)] })]),
      inventory([message('acme.Wide', { reserved: [base(2, 536870910)] })]),
    );
    expect(result.losses.map(({ start, end }) => [start, end])).toEqual([
      [1, 1],
      [536870911, 536870911],
    ]);
  });

  it('keeps same short names separate and reports incomplete input as inconclusive', () => {
    const result = diff(
      inventory([
        message('acme.v1.Item', { reserved: [base(2, 4)] }),
        message('beta.v1.Item', { reserved: [base(2, 4)] }),
      ]),
      inventory(
        [message('beta.v1.Item'), message('acme.v1.Item', { incomplete: true })],
        'incomplete',
      ),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.losses.map(({ fullName }) => fullName)).toEqual(['acme.v1.Item', 'beta.v1.Item']);
    expect(result.diagnostics).toContainEqual({
      code: 'inventory-incomplete',
      side: 'after',
      evidenceLevel: 'static_tool',
    });
  });
});
