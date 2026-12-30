import { describe, expect, it } from 'vitest';
import {
  PROTOBUF_DEFAULT_CHANGES_VERSION,
  diffProtobufDefaultChanges,
  type ProtobufDefaultField,
  type ProtobufDefaultInventory,
  type ProtobufDefaultMessage,
} from '../src/protobuf-default-changes.js';

const field = (
  number: number,
  name: string,
  type: string,
  extra: Partial<ProtobufDefaultField> = {},
): ProtobufDefaultField => ({ number, name, type, optional: true, ...extra });
const message = (
  fullName: string,
  fields: ProtobufDefaultField[],
  extra: Partial<ProtobufDefaultMessage> = {},
): ProtobufDefaultMessage => ({ fullName, syntax: 'proto2', fields, ...extra });
const inventory = (
  messages: ProtobufDefaultMessage[],
  status: ProtobufDefaultInventory['status'] = 'complete',
): ProtobufDefaultInventory => ({ status, messages });
const diff = (before: unknown, after: unknown) =>
  diffProtobufDefaultChanges({ before, after } as never);

describe('protobuf explicit scalar defaults', () => {
  it('matches by message and field number across a field rename and reports source locations', () => {
    const result = diff(
      inventory([
        message('acme.v1.Settings', [
          field(7, 'old_name', 'string', {
            defaultValue: 'legacy',
            source: { file: 'proto/settings.proto', line: 9 },
          }),
        ]),
      ]),
      inventory([
        message('acme.v1.Settings', [
          field(7, 'renamed', 'string', {
            defaultValue: 'modern',
            source: { file: 'proto/settings.proto', line: 10 },
          }),
        ]),
      ]),
    );
    expect(result).toEqual({
      validatorVersion: PROTOBUF_DEFAULT_CHANGES_VERSION,
      status: 'compared',
      diagnostics: [
        {
          code: 'default-changed',
          fullName: 'acme.v1.Settings',
          fieldNumber: 7,
          fieldName: 'renamed',
          fieldType: 'string',
          declarationChange: 'changed',
          effectiveValueChange: true,
          beforeValue: 'legacy',
          afterValue: 'modern',
          beforeSource: { file: 'proto/settings.proto', line: 9 },
          afterSource: { file: 'proto/settings.proto', line: 10 },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports added and removed defaults, distinguishing explicit syntax from effective value', () => {
    const result = diff(
      inventory([
        message('acme.v1.Config', [
          field(1, 'zero', 'int64'),
          field(2, 'enabled', 'bool', { defaultValue: true }),
        ]),
      ]),
      inventory([
        message('acme.v1.Config', [
          field(1, 'zero', 'int64', { defaultValue: '0' }),
          field(2, 'enabled', 'bool'),
        ]),
      ]),
    );
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'default-added',
        fullName: 'acme.v1.Config',
        fieldNumber: 1,
        fieldName: 'zero',
        fieldType: 'int64',
        declarationChange: 'added',
        effectiveValueChange: false,
        afterValue: '0',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'default-removed',
        fullName: 'acme.v1.Config',
        fieldNumber: 2,
        fieldName: 'enabled',
        fieldType: 'bool',
        declarationChange: 'removed',
        effectiveValueChange: true,
        beforeValue: true,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('compares exact large integers and canonical decimal spellings', () => {
    const result = diff(
      inventory([
        message('acme.v1.Counter', [
          field(1, 'count', 'uint64', { defaultValue: '18446744073709551614' }),
        ]),
      ]),
      inventory([
        message('acme.v1.Counter', [
          field(1, 'count', 'uint64', { defaultValue: '18446744073709551615' }),
        ]),
      ]),
    );
    expect(result.diagnostics[0]).toMatchObject({
      beforeValue: '18446744073709551614',
      afterValue: '18446744073709551615',
      effectiveValueChange: true,
    });
    const same = diff(
      inventory([message('acme.v1.Counter', [field(1, 'count', 'int64', { defaultValue: '-0' })])]),
      inventory([message('acme.v1.Counter', [field(1, 'count', 'int64', { defaultValue: '0' })])]),
    );
    expect(same.diagnostics).toEqual([]);
  });

  it('keeps equal field numbers in distinct messages independent', () => {
    const result = diff(
      inventory([
        message('acme.v1.One', [field(1, 'value', 'int32', { defaultValue: '1' })]),
        message('acme.v1.Two', [field(1, 'value', 'int32', { defaultValue: '2' })]),
      ]),
      inventory([
        message('acme.v1.One', [field(1, 'value', 'int32', { defaultValue: '3' })]),
        message('acme.v1.Two', [field(1, 'value', 'int32', { defaultValue: '2' })]),
      ]),
    );
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({ fullName: 'acme.v1.One', fieldNumber: 1 });
  });

  it('supports false and empty string as explicit values', () => {
    const result = diff(
      inventory([
        message('acme.v1.Flags', [
          field(1, 'enabled', 'bool', { defaultValue: true }),
          field(2, 'label', 'string', { defaultValue: 'x' }),
        ]),
      ]),
      inventory([
        message('acme.v1.Flags', [
          field(1, 'enabled', 'bool', { defaultValue: false }),
          field(2, 'label', 'string', { defaultValue: '' }),
        ]),
      ]),
    );
    expect(
      result.diagnostics.map((d) =>
        d.code === 'default-changed' ? d.effectiveValueChange : undefined,
      ),
    ).toEqual([true, true]);
  });

  it('leaves proto3, changed scalar types, unsupported values, and incomplete descriptors inconclusive', () => {
    const result = diff(
      inventory([
        message('acme.v1.Config', [
          field(1, 'enabled', 'bool', { defaultValue: true }),
          field(2, 'count', 'int32', { defaultValue: '4' }),
          field(3, 'bad', 'int32', { defaultValue: '999999999999' }),
        ]),
      ]),
      inventory([
        message(
          'acme.v1.Config',
          [
            field(1, 'enabled', 'bool', { defaultValue: false }),
            field(2, 'count', 'int64', { defaultValue: '5' }),
            field(3, 'bad', 'int32', { defaultValue: '5' }),
          ],
          { incomplete: true },
        ),
      ]),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.map((d) => d.code)).toContain('incomplete-message');
    expect(result.diagnostics.map((d) => d.code)).toContain('unsupported-field');
    expect(result.diagnostics.map((d) => d.code)).toContain('unsupported-default');
    expect(
      result.diagnostics.filter((d) => d.code === 'default-changed').map((d) => d.fieldNumber),
    ).toEqual([1]);
    const proto3 = diff(
      inventory([message('acme.v1.Flags', [field(1, 'enabled', 'bool', { defaultValue: true })])]),
      inventory([
        message('acme.v1.Flags', [field(1, 'enabled', 'bool', { defaultValue: false })], {
          syntax: 'proto3',
        }),
      ]),
    );
    expect(proto3.status).toBe('inconclusive');
    expect(proto3.diagnostics[0]?.code).toBe('unsupported-syntax');
  });

  it('uses the source location from the side of unsupported field and default diagnostics', () => {
    const unsupportedDefault = diff(
      inventory([
        message('acme.v1.Config', [
          field(1, 'count', 'int32', {
            defaultValue: '9999999999',
            source: { file: 'old.proto', line: 10 },
          }),
        ]),
      ]),
      inventory([
        message('acme.v1.Config', [
          field(1, 'count', 'int32', {
            defaultValue: '5',
            source: { file: 'new.proto', line: 20 },
          }),
        ]),
      ]),
    );
    expect(unsupportedDefault.diagnostics).toContainEqual({
      code: 'unsupported-default',
      side: 'before',
      fullName: 'acme.v1.Config',
      fieldNumber: 1,
      source: { file: 'old.proto', line: 10 },
      evidenceLevel: 'static_tool',
    });

    const unsupportedField = diff(
      inventory([
        message('acme.v1.Config', [
          field(1, 'count', 'int32', {
            optional: false,
            source: { file: 'old.proto', line: 11 },
          }),
        ]),
      ]),
      inventory([
        message('acme.v1.Config', [
          field(1, 'count', 'int32', {
            defaultValue: '5',
            source: { file: 'new.proto', line: 21 },
          }),
        ]),
      ]),
    );
    expect(unsupportedField.diagnostics).toContainEqual({
      code: 'unsupported-field',
      side: 'before',
      fullName: 'acme.v1.Config',
      fieldNumber: 1,
      source: { file: 'old.proto', line: 11 },
      evidenceLevel: 'static_tool',
    });
  });

  it('reports incomplete inventory and suppresses inference for absent retained messages', () => {
    const result = diff(
      inventory([message('acme.v1.Config', [field(1, 'value', 'int32')])], 'unknown'),
      inventory([message('acme.v1.Config', [field(1, 'value', 'int32', { defaultValue: '5' })])]),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.map((d) => d.code)).toContain('inventory-unknown');
  });

  it('rejects malformed identities, duplicate field numbers, and unsafe source paths without echoing input', () => {
    const invalid: unknown[] = [
      inventory([message('bad..name', [])]),
      inventory([message('acme.v1.Bad', [field(1, 'a', 'int32'), field(1, 'b', 'int32')])]),
      inventory([
        message('acme.v1.Bad', [
          field(1, 'a', 'int32', { source: { file: '../private.proto', line: 1 } }),
        ]),
      ]),
    ];
    for (const value of invalid)
      expect(() => diff(value, inventory([]))).toThrow('invalid normalized input');
  });
});
