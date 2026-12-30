import { describe, expect, it } from 'vitest';
import {
  diffProtobufFieldCardinality,
  type ProtobufCardinalityField,
  type ProtobufCardinalityInventory,
  type ProtobufCardinalityMessage,
} from '../src/protobuf-field-cardinality.js';

const field = (
  number: number,
  cardinality: ProtobufCardinalityField['cardinality'],
  extra: Partial<ProtobufCardinalityField> = {},
): ProtobufCardinalityField => ({
  number,
  name: `field_${number}`,
  type: 'string',
  syntax: 'proto3',
  cardinality,
  ...extra,
});
const message = (
  fullName: string,
  fields: ProtobufCardinalityField[],
  extra: Partial<ProtobufCardinalityMessage> = {},
): ProtobufCardinalityMessage => ({ fullName, fields, ...extra });
const inventory = (
  messages: ProtobufCardinalityMessage[],
  status: ProtobufCardinalityInventory['status'] = 'complete',
): ProtobufCardinalityInventory => ({ status, messages });
const diff = (before: ProtobufCardinalityInventory, after: ProtobufCardinalityInventory) =>
  diffProtobufFieldCardinality({ before, after });

describe('protobuf field cardinality delta', () => {
  it('reports repeated to singular with both sources', () => {
    const result = diff(
      inventory([
        message('acme.v1.Items', [
          field(1, 'repeated', { source: { file: 'items.proto', line: 3 } }),
        ]),
      ]),
      inventory([
        message('acme.v1.Items', [
          field(1, 'singular', { source: { file: 'items.proto', line: 4 } }),
        ]),
      ]),
    );
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-field-cardinality',
        fullName: 'acme.v1.Items',
        fieldNumber: 1,
        fieldName: 'field_1',
        beforeSyntax: 'proto3',
        afterSyntax: 'proto3',
        beforeCardinality: 'repeated',
        afterCardinality: 'singular',
        beforeSource: { file: 'items.proto', line: 3 },
        afterSource: { file: 'items.proto', line: 4 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('matches by fully qualified message and number, keeping identical numbers distinct', () => {
    const before = inventory([
      message('zeta.Msg', [field(1, 'singular')]),
      message('alpha.Msg', [field(1, 'repeated')]),
    ]);
    const after = inventory([
      message('alpha.Msg', [field(1, 'singular')]),
      message('zeta.Msg', [field(1, 'repeated')]),
    ]);
    expect(diff(before, after).diagnostics).toMatchObject([
      {
        fullName: 'alpha.Msg',
        fieldNumber: 1,
        beforeCardinality: 'repeated',
        afterCardinality: 'singular',
      },
      {
        fullName: 'zeta.Msg',
        fieldNumber: 1,
        beforeCardinality: 'singular',
        afterCardinality: 'repeated',
      },
    ]);
  });

  it('reports proto2 required versus optional and allows a rename with unchanged cardinality', () => {
    const before = inventory([
      message('acme.Msg', [
        field(1, 'required', { syntax: 'proto2', name: 'old_name' }),
        field(2, 'optional', { syntax: 'proto2', name: 'old_optional' }),
      ]),
    ]);
    const after = inventory([
      message('acme.Msg', [
        field(1, 'optional', { syntax: 'proto2', name: 'new_name' }),
        field(2, 'optional', { syntax: 'proto2', name: 'new_optional' }),
      ]),
    ]);
    expect(diff(before, after).diagnostics).toEqual([
      expect.objectContaining({
        fieldNumber: 1,
        beforeCardinality: 'required',
        afterCardinality: 'optional',
        fieldName: 'new_name',
      }),
    ]);
  });

  it('ignores map entries, synthetic optional oneofs and ambiguous descriptors', () => {
    const before = inventory([
      message('acme.Msg', [
        field(1, 'singular', { mapEntry: true }),
        field(2, 'singular', { syntheticOptionalOneof: true }),
        field(3, 'singular', { ambiguous: true }),
      ]),
    ]);
    const after = inventory([
      message('acme.Msg', [
        field(1, 'repeated', { mapEntry: true }),
        field(2, 'repeated', { syntheticOptionalOneof: true }),
        field(3, 'repeated', { ambiguous: true }),
      ]),
    ]);
    expect(diff(before, after).diagnostics).toEqual([]);
  });

  it('rejects duplicate field numbers and invalid or incomplete descriptors safely', () => {
    const duplicate = inventory([
      message('acme.Msg', [field(1, 'singular'), field(1, 'repeated')]),
    ]);
    expect(() => diff(duplicate, inventory([]))).toThrow('invalid normalized input');
    expect(() =>
      diff(inventory([message('acme.Msg', [field(1, 'required')])]), inventory([])),
    ).toThrow('invalid normalized input');
    const partial = diff(
      inventory([message('acme.Msg', [field(1, 'repeated')])]),
      inventory([message('acme.Msg', [field(1, 'singular')], { incomplete: true })]),
    );
    expect(partial.status).toBe('inconclusive');
    expect(partial.diagnostics.map((d) => d.code)).toEqual([
      'incomplete-message',
      'changed-field-cardinality',
    ]);
  });

  it('keeps diagnostic ordering stable under inventory and field reordering', () => {
    const left = inventory([
      message('z.Msg', [field(2, 'repeated'), field(1, 'repeated')]),
      message('a.Msg', [field(1, 'repeated')]),
    ]);
    const leftReordered = inventory([
      message('a.Msg', [field(1, 'repeated')]),
      message('z.Msg', [field(1, 'repeated'), field(2, 'repeated')]),
    ]);
    const right = inventory([
      message('z.Msg', [field(2, 'singular'), field(1, 'singular')]),
      message('a.Msg', [field(1, 'singular')]),
    ]);
    expect(diff(left, right)).toEqual(diff(leftReordered, right));
  });
});
