import { describe, expect, it } from 'vitest';
import {
  diffProtobufMapTypes,
  type ProtobufMapField,
  type ProtobufMapInventory,
} from '../src/protobuf-map-types.js';

const mapField = (overrides: Partial<ProtobufMapField> = {}): ProtobufMapField => ({
  fullName: 'acme.v1.Catalog',
  fieldNumber: 4,
  entryName: 'acme.v1.Catalog.ItemsEntry',
  keyType: 'string',
  valueType: { kind: 'scalar', identity: 'int32' },
  ...overrides,
});
const inventory = (
  maps: ProtobufMapField[],
  status: ProtobufMapInventory['status'] = 'complete',
): ProtobufMapInventory => ({ status, maps });
const diff = (before: unknown, after: unknown) => diffProtobufMapTypes({ before, after } as never);

describe('protobuf map type comparison', () => {
  it('reports key and scalar value drift separately with source references', () => {
    const result = diff(
      inventory([mapField({ source: { file: 'proto/catalog.proto', line: 8 } })]),
      inventory([
        mapField({
          keyType: 'uint64',
          valueType: { kind: 'scalar', identity: 'bytes' },
          source: { file: 'proto/catalog.proto', line: 9 },
        }),
      ]),
    );
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-map-key-type',
        fullName: 'acme.v1.Catalog',
        fieldNumber: 4,
        beforeType: 'string',
        afterType: 'uint64',
        beforeSource: { file: 'proto/catalog.proto', line: 8 },
        afterSource: { file: 'proto/catalog.proto', line: 9 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-map-value-type',
        fullName: 'acme.v1.Catalog',
        fieldNumber: 4,
        beforeType: { kind: 'scalar', identity: 'int32' },
        afterType: { kind: 'scalar', identity: 'bytes' },
        beforeSource: { file: 'proto/catalog.proto', line: 8 },
        afterSource: { file: 'proto/catalog.proto', line: 9 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('compares fully resolved message identities even when short names match', () => {
    const result = diff(
      inventory([mapField({ valueType: { kind: 'message', identity: 'alpha.v1.Record' } })]),
      inventory([mapField({ valueType: { kind: 'message', identity: 'beta.v1.Record' } })]),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-map-value-type',
        fullName: 'acme.v1.Catalog',
        fieldNumber: 4,
        beforeType: { kind: 'message', identity: 'alpha.v1.Record' },
        afterType: { kind: 'message', identity: 'beta.v1.Record' },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores map entry renames and ordinary fields without explicit map metadata', () => {
    const before = inventory([mapField()]);
    const renamed = inventory([
      mapField({
        entryName: 'acme.v1.Catalog.RenamedItemsEntry',
        keyType: 'bool',
        valueType: { kind: 'scalar', identity: 'bytes' },
      }),
    ]);
    expect(diff(before, renamed).diagnostics).toEqual([]);
    expect(diff(inventory([]), inventory([]))).toMatchObject({
      status: 'compared',
      diagnostics: [],
    });
  });

  it('marks incomplete and unknown map inventories inconclusive while preserving observed drift', () => {
    const result = diff(
      inventory([mapField()], 'incomplete'),
      inventory([mapField({ keyType: 'int64' })], 'unknown'),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      { code: 'map-inventory-incomplete', side: 'before', evidenceLevel: 'static_tool' },
      { code: 'map-inventory-unknown', side: 'after', evidenceLevel: 'static_tool' },
      {
        code: 'changed-map-key-type',
        fullName: 'acme.v1.Catalog',
        fieldNumber: 4,
        beforeType: 'string',
        afterType: 'int64',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('rejects illegal key types, unresolved values, malformed references and duplicate message field numbers', () => {
    const invalidInputs: unknown[] = [
      inventory([mapField({ keyType: 'float' })]),
      inventory([mapField({ valueType: { kind: 'message', identity: '' } })]),
      inventory([mapField({ valueType: { kind: 'scalar', identity: 'Record' } })]),
      inventory([mapField(), mapField({ keyType: 'int32' })]),
      inventory([mapField({ source: { file: '../hidden.proto', line: 1 } })]),
    ];
    for (const bad of invalidInputs)
      expect(() => diff(bad, inventory([]))).toThrow('invalid normalized input');
  });

  it('is deterministic across inventory ordering and does not mutate input', () => {
    const first = mapField({ fullName: 'zeta.v1.Bag', fieldNumber: 3 });
    const second = mapField({ fullName: 'alpha.v1.Bag', fieldNumber: 1 });
    const before = inventory([first, second]);
    const after = inventory([
      mapField({ fullName: 'zeta.v1.Bag', fieldNumber: 3, keyType: 'int32' }),
      mapField({ fullName: 'alpha.v1.Bag', fieldNumber: 1, keyType: 'bool' }),
    ]);
    const snapshot = structuredClone({ before, after });
    expect(diff(before, after)).toEqual(diff(inventory([second, first]), after));
    expect({ before, after }).toEqual(snapshot);
  });
});
