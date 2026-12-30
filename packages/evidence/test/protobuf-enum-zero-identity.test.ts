import { describe, expect, it } from 'vitest';
import {
  diffProtobufEnumZeroIdentity,
  type ProtobufEnumDeclaration,
  type ProtobufEnumInventory,
} from '../src/protobuf-enum-zero-identity.js';

const declaration = (
  fullName: string,
  values: ProtobufEnumDeclaration['values'],
  extra: Partial<ProtobufEnumDeclaration> = {},
): ProtobufEnumDeclaration => ({
  fullName,
  values,
  allowAlias: true,
  orderAvailable: true,
  ...extra,
});
const inventory = (
  enums: ProtobufEnumDeclaration[],
  status: ProtobufEnumInventory['status'] = 'complete',
): ProtobufEnumInventory => ({ status, enums });
const diff = (before: ProtobufEnumInventory, after: ProtobufEnumInventory) =>
  diffProtobufEnumZeroIdentity({ before, after });

describe('protobuf first zero-valued enum identity', () => {
  it('reports a reordered zero alias with qualified name and both source locations', () => {
    expect(
      diff(
        inventory([
          declaration('acme.v1.State', [
            { name: 'STATE_UNSPECIFIED', number: 0, source: { file: 'state.proto', line: 4 } },
            { name: 'STATE_UNKNOWN', number: 0, source: { file: 'state.proto', line: 5 } },
          ]),
        ]),
        inventory([
          declaration('acme.v1.State', [
            { name: 'STATE_UNKNOWN', number: 0, source: { file: 'state.proto', line: 4 } },
            { name: 'STATE_UNSPECIFIED', number: 0, source: { file: 'state.proto', line: 5 } },
          ]),
        ]),
      ),
    ).toEqual({
      validatorVersion: '1.0.0',
      status: 'compared',
      diagnostics: [
        {
          code: 'changed-first-zero-name',
          fullName: 'acme.v1.State',
          beforeName: 'STATE_UNSPECIFIED',
          afterName: 'STATE_UNKNOWN',
          beforeSource: { file: 'state.proto', line: 4 },
          afterSource: { file: 'state.proto', line: 4 },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores aliases appended after the first zero and changes to nonzero aliases', () => {
    expect(
      diff(
        inventory([
          declaration('acme.State', [
            { name: 'STATE_UNSPECIFIED', number: 0 },
            { name: 'STATE_READY', number: 1 },
          ]),
        ]),
        inventory([
          declaration('acme.State', [
            { name: 'STATE_UNSPECIFIED', number: 0 },
            { name: 'STATE_READY', number: 1 },
            { name: 'STATE_DEFAULT', number: 0 },
            { name: 'STATE_PREPARED', number: 1 },
          ]),
        ]),
      ).diagnostics,
    ).toEqual([]);
  });

  it('matches qualified enum names and ignores unrelated packages', () => {
    expect(
      diff(
        inventory([declaration('acme.v1.State', [{ name: 'OLD_ZERO', number: 0 }])]),
        inventory([
          declaration('other.v1.State', [{ name: 'OTHER_ZERO', number: 0 }]),
          declaration('acme.v1.State', [{ name: 'NEW_ZERO', number: 0 }]),
        ]),
      ).diagnostics,
    ).toMatchObject([{ fullName: 'acme.v1.State', beforeName: 'OLD_ZERO', afterName: 'NEW_ZERO' }]);
  });

  it('requires allow_alias when numbers are duplicated and rejects duplicate names', () => {
    expect(() =>
      diff(
        inventory([
          declaration(
            'acme.State',
            [
              { name: 'ZERO', number: 0 },
              { name: 'ALSO_ZERO', number: 0 },
            ],
            { allowAlias: false },
          ),
        ]),
        inventory([]),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      diff(
        inventory([declaration('acme.State', [{ name: 'ZERO', number: 0 }])]),
        inventory([
          declaration('acme.State', [
            { name: 'ZERO', number: 0 },
            { name: 'ZERO', number: 1 },
          ]),
        ]),
      ),
    ).toThrow('invalid normalized input');
  });

  it('declines comparisons when source order is unavailable', () => {
    expect(
      diff(
        inventory([
          declaration('acme.State', [{ name: 'OLD_ZERO', number: 0 }], {
            orderAvailable: false,
          }),
        ]),
        inventory([declaration('acme.State', [{ name: 'NEW_ZERO', number: 0 }])]),
      ),
    ).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'enum-order-unavailable', fullName: 'acme.State', side: 'before' }],
    });
  });

  it('declines conclusions from incomplete enum or inventory data', () => {
    expect(
      diff(
        inventory([declaration('acme.State', [{ name: 'OLD_ZERO', number: 0 }])], 'incomplete'),
        inventory([
          declaration('acme.State', [{ name: 'NEW_ZERO', number: 0 }], { incomplete: true }),
        ]),
      ),
    ).toMatchObject({
      status: 'inconclusive',
      diagnostics: [
        { code: 'inventory-incomplete', side: 'before' },
        { code: 'incomplete-enum', fullName: 'acme.State', side: 'after' },
      ],
    });
  });

  it('rejects duplicate qualified enum declarations', () => {
    const duplicate = declaration('acme.State', [{ name: 'ZERO', number: 0 }]);
    expect(() => diff(inventory([duplicate, duplicate]), inventory([]))).toThrow(
      'invalid normalized input',
    );
  });
});
