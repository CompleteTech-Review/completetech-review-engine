import { describe, expect, it } from 'vitest';
import {
  diffProtobufMapEntryConversion,
  type ProtobufMapEntryConversionInventory,
} from '../src/protobuf-map-entry-conversion.js';
import type {
  ProtobufCardinalityField,
  ProtobufCardinalityMessage,
} from '../src/protobuf-field-cardinality.js';
import type { ProtobufMapField } from '../src/protobuf-map-types.js';

const field = (
  number: number,
  name: string,
  type: string,
  extra: Partial<ProtobufCardinalityField> = {},
): ProtobufCardinalityField => ({
  number,
  name,
  type,
  syntax: 'proto3',
  cardinality: 'singular',
  ...extra,
});
const message = (
  fullName: string,
  fields: ProtobufCardinalityField[],
  extra: Partial<ProtobufCardinalityMessage> = {},
): ProtobufCardinalityMessage => ({ fullName, fields, ...extra });
const map = (extra: Partial<ProtobufMapField> = {}): ProtobufMapField => ({
  fullName: 'acme.Catalog',
  fieldNumber: 4,
  entryName: 'acme.Catalog.ItemsEntry',
  keyType: 'string',
  valueType: { kind: 'scalar', identity: 'int32' },
  source: { file: 'catalog.proto', line: 4 },
  ...extra,
});
const entry = (fullName = 'acme.Catalog.ItemsEntry', extras: ProtobufCardinalityField[] = []) =>
  message(fullName, [
    field(1, 'key', 'string', { source: { file: 'catalog.proto', line: 5 } }),
    field(2, 'value', 'int32', { source: { file: 'catalog.proto', line: 6 } }),
    ...extras,
  ]);
const side = (
  messages: ProtobufCardinalityMessage[],
  maps: ProtobufMapField[] = [],
  messageStatus: 'complete' | 'incomplete' | 'unknown' = 'complete',
  mapStatus: 'complete' | 'incomplete' | 'unknown' = 'complete',
): ProtobufMapEntryConversionInventory => ({
  messages: { status: messageStatus, messages },
  maps: { status: mapStatus, maps },
});
const diff = (
  before: ProtobufMapEntryConversionInventory,
  after: ProtobufMapEntryConversionInventory,
) => diffProtobufMapEntryConversion({ before, after });

const repeated = (entryName = 'acme.Catalog.ItemsEntry') =>
  message('acme.Catalog', [
    field(4, 'items', entryName, {
      cardinality: 'repeated',
      source: { file: 'catalog.proto', line: 10 },
    }),
  ]);

describe('protobuf map and explicit entry conversion', () => {
  it('reports map to repeated entry, including a renamed entry and matched source coordinates', () => {
    const result = diff(
      side([entry()], [map()]),
      side([repeated('acme.Catalog.RenamedEntry'), entry('acme.Catalog.RenamedEntry')]),
    );
    expect(result).toMatchObject({
      status: 'compared',
      diagnostics: [
        {
          code: 'map-entry-representation-changed',
          direction: 'map-to-repeated-entry',
          fullName: 'acme.Catalog',
          fieldNumber: 4,
          beforeEntryName: 'acme.Catalog.ItemsEntry',
          afterEntryName: 'acme.Catalog.RenamedEntry',
          beforeSources: [
            { file: 'catalog.proto', line: 4 },
            { file: 'catalog.proto', line: 5 },
            { file: 'catalog.proto', line: 6 },
          ],
          afterSources: [
            { file: 'catalog.proto', line: 10 },
            { file: 'catalog.proto', line: 5 },
            { file: 'catalog.proto', line: 6 },
          ],
        },
      ],
    });
  });

  it('reports repeated entry to map', () => {
    expect(diff(side([repeated(), entry()]), side([entry()], [map()])).diagnostics).toMatchObject([
      { direction: 'repeated-entry-to-map', fieldNumber: 4 },
    ]);
  });

  it('requires declared map metadata, exact unambiguous key/value entry fields, and matching enclosing field', () => {
    expect(
      diff(
        side([
          message('acme.Catalog', [
            field(4, 'items', 'acme.Catalog.ItemsEntry', { cardinality: 'repeated' }),
          ]),
          entry(),
        ]),
        side([
          message('acme.Catalog', [
            field(4, 'items', 'acme.Catalog.ItemsEntry', { cardinality: 'repeated' }),
          ]),
          entry(),
        ]),
      ).diagnostics,
    ).toEqual([]);
    expect(
      diff(
        side([entry('acme.Catalog.ItemsEntry', [field(3, 'extra', 'bool')])], [map()]),
        side([repeated(), entry()]),
      ).diagnostics,
    ).toEqual([]);
    expect(
      diff(
        side([entry()], [map()]),
        side([
          repeated('acme.Catalog.ItemsEntry'),
          entry(),
          message('other.Catalog', [
            field(4, 'items', 'acme.Catalog.ItemsEntry', { cardinality: 'repeated' }),
          ]),
        ]),
      ).diagnostics,
    ).toHaveLength(1);
    expect(
      diff(
        side([entry('acme.Catalog.Entry')], [map({ entryName: 'acme.Catalog.Entry' })]),
        side([repeated('acme.Catalog.Entry'), entry('acme.Catalog.Entry')]),
      ).diagnostics,
    ).toHaveLength(1);
  });

  it('does not report incomplete imports or ambiguous entry field descriptors as conversions', () => {
    const missing = side([repeated('shared.Entry')], [], 'incomplete', 'incomplete');
    const result = diff(
      missing,
      side([entry('shared.Entry')], [map({ entryName: 'shared.Entry' })]),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([
        { code: 'message-inventory-incomplete', side: 'before', evidenceLevel: 'static_tool' },
        { code: 'map-inventory-incomplete', side: 'before', evidenceLevel: 'static_tool' },
      ]),
    );
    const ambiguous = entry('acme.Catalog.ItemsEntry', [field(3, 'extra', 'string')]);
    expect(diff(side([ambiguous], [map()]), side([repeated(), ambiguous])).diagnostics).toEqual([]);
  });

  it('requires singular, unambiguous key and value fields in either conversion direction', () => {
    const repeatedKey = message('acme.Catalog.ItemsEntry', [
      field(1, 'key', 'string', { cardinality: 'repeated' }),
      field(2, 'value', 'int32'),
    ]);
    const ambiguousValue = message('acme.Catalog.ItemsEntry', [
      field(1, 'key', 'string'),
      field(2, 'value', 'int32', { ambiguous: true }),
    ]);
    for (const invalidEntry of [repeatedKey, ambiguousValue]) {
      expect(diff(side([entry()], [map()]), side([repeated(), invalidEntry])).diagnostics).toEqual(
        [],
      );
      expect(diff(side([repeated(), invalidEntry]), side([entry()], [map()])).diagnostics).toEqual(
        [],
      );
    }
  });
});
