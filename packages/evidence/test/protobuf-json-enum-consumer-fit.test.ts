import { describe, expect, it } from 'vitest';
import {
  diffProtobufJsonEnumConsumerFit as diff,
  type ProtobufJsonEnumField,
  type ProtobufJsonEnumFieldInventory,
  type ProtobufJsonEnumInventory,
} from '../src/protobuf-json-enum-consumer-fit.js';
const field = (
  message: string,
  number: number,
  enumType: string,
  name = `field_${number}`,
): ProtobufJsonEnumField => ({ message, number, enumType, name });
const fields = (...items: ProtobufJsonEnumField[]): ProtobufJsonEnumFieldInventory => ({
  status: 'complete',
  fields: items,
});
const enums = (
  fullName: string,
  values: Array<{ name: string; number: number }>,
  more: Array<{ fullName: string; values: Array<{ name: string; number: number }> }> = [],
): ProtobufJsonEnumInventory => ({ status: 'complete', enums: [{ fullName, values }, ...more] });
const base = (extra: Record<string, unknown> = {}): Parameters<typeof diff>[0] =>
  ({
    beforeFields: fields(field('acme.api.Request', 1, 'acme.v1.State')),
    afterFields: fields(field('acme.api.Request', 1, 'acme.v1.State')),
    beforeEnums: enums('acme.v1.State', [
      { name: 'UNKNOWN', number: 0 },
      { name: 'READY', number: 1 },
      { name: 'OLD_READY', number: 1 },
    ]),
    afterEnums: enums('acme.v1.State', [
      { name: 'UNKNOWN', number: 0 },
      { name: 'READY', number: 1 },
    ]),
    consumers: {
      status: 'complete',
      spellings: [
        {
          message: 'acme.api.Request',
          fieldNumber: 1,
          enumType: 'acme.v1.State',
          spelling: 'OLD_READY',
          source: { file: 'consumer/input.json', line: 8 },
        },
      ],
    },
    ...extra,
  }) as Parameters<typeof diff>[0];
describe('protobuf JSON enum consumer fit', () => {
  it('distinguishes a removed alias from a retained spelling reassigned to another number', () => {
    const removed = diff(base());
    expect(removed).toMatchObject({
      status: 'compared',
      diagnostics: [
        {
          code: 'removed-consumer-enum-alias',
          message: 'acme.api.Request',
          fieldNumber: 1,
          enumType: 'acme.v1.State',
          spelling: 'OLD_READY',
          number: 1,
          consumerSource: { file: 'consumer/input.json', line: 8 },
          evidenceLevel: 'static_tool',
        },
      ],
    });
    const reassigned = diff(
      base({
        afterEnums: enums('acme.v1.State', [
          { name: 'UNKNOWN', number: 0 },
          { name: 'READY', number: 1 },
          { name: 'OLD_READY', number: 2 },
        ]),
      }),
    );
    expect(reassigned.diagnostics).toMatchObject([
      { code: 'reassigned-consumer-enum-spelling', beforeNumber: 1, afterNumber: 2 },
    ]);
  });
  it('uses fully qualified enum identities across packages and matches fields independently when enums are shared', () => {
    const input = base({
      beforeFields: fields(
        field('acme.api.Request', 1, 'acme.v1.State'),
        field('beta.api.Request', 2, 'beta.v1.State'),
        field('acme.api.Other', 3, 'acme.v1.State'),
      ),
      afterFields: fields(
        field('acme.api.Other', 3, 'acme.v1.State'),
        field('beta.api.Request', 2, 'beta.v1.State'),
        field('acme.api.Request', 1, 'acme.v1.State'),
      ),
      beforeEnums: enums(
        'acme.v1.State',
        [
          { name: 'X', number: 1 },
          { name: 'ALIAS', number: 1 },
        ],
        [{ fullName: 'beta.v1.State', values: [{ name: 'ALIAS', number: 8 }] }],
      ),
      afterEnums: enums(
        'beta.v1.State',
        [{ name: 'ALIAS', number: 9 }],
        [{ fullName: 'acme.v1.State', values: [{ name: 'X', number: 1 }] }],
      ),
      consumers: {
        status: 'complete',
        spellings: [
          {
            message: 'beta.api.Request',
            fieldNumber: 2,
            enumType: 'beta.v1.State',
            spelling: 'ALIAS',
          },
          {
            message: 'acme.api.Other',
            fieldNumber: 3,
            enumType: 'acme.v1.State',
            spelling: 'ALIAS',
          },
        ],
      },
    });
    expect(diff(input).diagnostics).toMatchObject([
      {
        code: 'reassigned-consumer-enum-spelling',
        message: 'beta.api.Request',
        fieldNumber: 2,
        enumType: 'beta.v1.State',
      },
      {
        code: 'removed-consumer-enum-alias',
        message: 'acme.api.Other',
        fieldNumber: 3,
        enumType: 'acme.v1.State',
      },
    ]);
  });
  it('ignores order changes and unchanged aliases while preserving deterministic permutations', () => {
    const input = base({
      beforeEnums: enums('acme.v1.State', [
        { name: 'A', number: 1 },
        { name: 'B', number: 1 },
      ]),
      afterEnums: enums('acme.v1.State', [
        { name: 'B', number: 1 },
        { name: 'A', number: 1 },
      ]),
      consumers: {
        status: 'complete',
        spellings: [
          { message: 'acme.api.Request', fieldNumber: 1, enumType: 'acme.v1.State', spelling: 'A' },
          { message: 'acme.api.Request', fieldNumber: 1, enumType: 'acme.v1.State', spelling: 'B' },
        ],
      },
    });
    expect(diff(input).diagnostics).toEqual([]);
    expect(
      diff({
        ...input,
        beforeFields: fields(...[...input.beforeFields.fields].reverse()),
        beforeEnums: {
          ...input.beforeEnums,
          enums: [...input.beforeEnums.enums]
            .reverse()
            .map((e) => ({ ...e, values: [...e.values].reverse() })),
        },
        consumers: { ...input.consumers, spellings: [...input.consumers.spellings].reverse() },
      }),
    ).toEqual(diff(input));
  });
  it('reports unresolved types and incomplete inputs without claiming consumer loss', () => {
    const unresolved = diff(base({ beforeEnums: enums('other.v1.State', []) }));
    expect(unresolved.status).toBe('inconclusive');
    expect(unresolved.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'unresolved-enum-type', side: 'before' }),
    );
    expect(unresolved.diagnostics.some((x) => x.code === 'removed-consumer-enum-alias')).toBe(
      false,
    );
    const incomplete = diff(base({ consumers: { status: 'unknown', spellings: [] } }));
    expect(incomplete).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inventory-unknown', input: 'consumers' }],
    });
  });
  it('orders unresolved findings by spelling and consumer source regardless of input order', () => {
    const input = base({
      beforeEnums: enums('other.v1.State', []),
      consumers: {
        status: 'complete',
        spellings: [
          {
            message: 'acme.api.Request',
            fieldNumber: 1,
            enumType: 'acme.v1.State',
            spelling: 'ALPHA',
            source: { file: 'c/a.json', line: 3 },
          },
          {
            message: 'acme.api.Request',
            fieldNumber: 1,
            enumType: 'acme.v1.State',
            spelling: 'BETA',
            source: { file: 'c/b.json', line: 9 },
          },
        ],
      },
    });
    const forward = diff(input);
    const reversed = diff({
      ...input,
      consumers: { ...input.consumers, spellings: [...input.consumers.spellings].reverse() },
    });
    expect(reversed).toEqual(forward);
    expect(forward.diagnostics).toMatchObject([
      {
        code: 'unresolved-enum-type',
        spelling: 'ALPHA',
        consumerSource: { file: 'c/a.json', line: 3 },
      },
      {
        code: 'unresolved-enum-type',
        spelling: 'BETA',
        consumerSource: { file: 'c/b.json', line: 9 },
      },
    ]);
  });
  it('rejects malformed, duplicate, sparse, and over-bound inputs', () => {
    const input = base();
    const bad = [
      null,
      {
        ...input,
        consumers: {
          status: 'complete',
          spellings: [
            { message: 'bad..name', fieldNumber: 1, enumType: 'acme.v1.State', spelling: 'X' },
          ],
        },
      },
      { ...input, beforeFields: { status: 'complete', fields: new Array(1) } },
      {
        ...input,
        beforeEnums: enums('acme.v1.State', [
          { name: 'X', number: 1 },
          { name: 'X', number: 2 },
        ]),
      },
      {
        ...input,
        consumers: {
          status: 'complete',
          spellings: [
            {
              message: 'acme.api.Request',
              fieldNumber: 1,
              enumType: 'acme.v1.State',
              spelling: 'X',
            },
            {
              message: 'acme.api.Request',
              fieldNumber: 1,
              enumType: 'acme.v1.State',
              spelling: 'X',
            },
          ],
        },
      },
      {
        ...input,
        consumers: {
          status: 'complete',
          spellings: new Array(10001).fill({
            message: 'acme.api.Request',
            fieldNumber: 1,
            enumType: 'acme.v1.State',
            spelling: 'X',
          }),
        },
      },
    ];
    for (const item of bad) expect(() => diff(item as never)).toThrow('invalid normalized input');
  });
  it('accepts the exact consumer inventory limit and rejects the next record', () => {
    const spellings = Array.from({ length: 10_000 }, (_, index) => ({
      message: `acme.api.Request${index}`,
      fieldNumber: 1,
      enumType: 'acme.v1.State',
      spelling: 'VALUE',
    }));
    const input = base({ consumers: { status: 'complete', spellings } });
    expect(diff(input).status).toBe('compared');
    expect(() =>
      diff({
        ...input,
        consumers: {
          status: 'complete',
          spellings: [...spellings, { ...spellings[0]!, message: 'acme.api.Overflow' }],
        },
      }),
    ).toThrow('invalid normalized input');
  });
});
