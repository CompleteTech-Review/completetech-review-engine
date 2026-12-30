import { describe, expect, it } from 'vitest';
import {
  ARRAY_ELEMENT_PATH_SEGMENT,
  LOG_ARRAY_ELEMENT_CONTRACTS_VERSION,
  compareLogArrayElementContracts,
  type LogArrayElementInventory,
} from '../src/log-array-element-contracts.js';

const inventory = (
  version: string,
  fields: LogArrayElementInventory['contract']['events'][number]['fields'],
  complete = true,
): LogArrayElementInventory => ({
  complete,
  contract: { version, events: [{ name: 'request', fields }] },
});

describe('log array element contracts', () => {
  it('reports removed required element fields, optionality weakening and type changes with array boundaries', () => {
    const before = inventory('1.0.0', [
      {
        name: 'items',
        type: 'array',
        required: true,
        items: {
          type: 'object',
          properties: [
            { name: 'id', type: 'string', required: true },
            { name: 'qty', type: 'number', required: true },
            { name: 'sku', type: 'string', required: true },
            {
              name: 'meta',
              type: 'object',
              required: false,
              properties: [{ name: 'tag', type: 'boolean', required: true }],
            },
          ],
        },
      },
    ]);
    const after = inventory('2.0.0', [
      {
        name: 'items',
        type: 'array',
        required: true,
        items: {
          type: 'object',
          properties: [
            { name: 'id', type: 'string', required: false },
            { name: 'qty', type: 'string', required: true },
            { name: 'meta', type: 'object', required: false, properties: [] },
            { name: 'note', type: 'string', required: false },
          ],
        },
      },
    ]);

    expect(compareLogArrayElementContracts({ before, after })).toEqual({
      validatorVersion: LOG_ARRAY_ELEMENT_CONTRACTS_VERSION,
      beforeVersion: '1.0.0',
      afterVersion: '2.0.0',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      diagnostics: [
        {
          code: 'required-became-optional',
          event: 'request',
          path: ['items', ARRAY_ELEMENT_PATH_SEGMENT, 'id'],
        },
        {
          code: 'removed-required-field',
          event: 'request',
          path: ['items', ARRAY_ELEMENT_PATH_SEGMENT, 'meta', 'tag'],
        },
        {
          code: 'changed-field-type',
          event: 'request',
          path: ['items', ARRAY_ELEMENT_PATH_SEGMENT, 'qty'],
          beforeType: 'number',
          afterType: 'string',
        },
        {
          code: 'removed-required-field',
          event: 'request',
          path: ['items', ARRAY_ELEMENT_PATH_SEGMENT, 'sku'],
        },
      ],
    });
  });

  it('distinguishes identical field names inside and outside an array and preserves literal dots', () => {
    const before = inventory('1', [
      { name: 'code', type: 'string', required: true },
      {
        name: 'items',
        type: 'array',
        required: true,
        items: {
          type: 'object',
          properties: [
            { name: 'code', type: 'number', required: true },
            { name: 'a.b', type: 'string', required: true },
            {
              name: 'a',
              type: 'object',
              required: true,
              properties: [{ name: 'b', type: 'boolean', required: true }],
            },
          ],
        },
      },
    ]);
    const after = inventory('2', [
      { name: 'code', type: 'boolean', required: true },
      {
        name: 'items',
        type: 'array',
        required: true,
        items: {
          type: 'object',
          properties: [
            { name: 'code', type: 'string', required: true },
            { name: 'a.b', type: 'string', required: false },
            {
              name: 'a',
              type: 'object',
              required: true,
              properties: [],
            },
          ],
        },
      },
    ]);

    expect(compareLogArrayElementContracts({ before, after }).diagnostics).toEqual([
      {
        code: 'changed-field-type',
        event: 'request',
        path: ['code'],
        beforeType: 'string',
        afterType: 'boolean',
      },
      {
        code: 'removed-required-field',
        event: 'request',
        path: ['items', ARRAY_ELEMENT_PATH_SEGMENT, 'a', 'b'],
      },
      {
        code: 'required-became-optional',
        event: 'request',
        path: ['items', ARRAY_ELEMENT_PATH_SEGMENT, 'a.b'],
      },
      {
        code: 'changed-field-type',
        event: 'request',
        path: ['items', ARRAY_ELEMENT_PATH_SEGMENT, 'code'],
        beforeType: 'number',
        afterType: 'string',
      },
    ]);
  });

  it('ignores reordered declarations and added optional fields', () => {
    const before = inventory('v1', [
      {
        name: 'entries',
        type: 'array',
        required: false,
        items: {
          type: 'object',
          properties: [
            { name: 'z', type: 'number', required: true },
            { name: 'a', type: 'string', required: false },
          ],
        },
      },
      { name: 'event_id', type: 'string', required: true },
    ]);
    const after = inventory('v2', [
      { name: 'event_id', type: 'string', required: true },
      {
        name: 'entries',
        type: 'array',
        required: false,
        items: {
          type: 'object',
          properties: [
            { name: 'extra', type: 'boolean', required: false },
            { name: 'a', type: 'string', required: false },
            { name: 'z', type: 'number', required: true },
          ],
        },
      },
    ]);

    expect(compareLogArrayElementContracts({ before, after })).toEqual({
      validatorVersion: LOG_ARRAY_ELEMENT_CONTRACTS_VERSION,
      beforeVersion: 'v1',
      afterVersion: 'v2',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      diagnostics: [],
    });
  });

  it('reports unsupported unions, heterogeneous tuples and unavailable schemas as inconclusive', () => {
    const before = inventory('1', [
      { name: 'mixed', type: 'array', required: true, items: { type: 'union' } },
      { name: 'pair', type: 'array', required: true, items: { type: 'tuple' } },
      { name: 'opaque', type: 'array', required: true, items: { type: 'unavailable' } },
      {
        name: 'known',
        type: 'array',
        required: true,
        items: {
          type: 'object',
          properties: [{ name: 'id', type: 'string', required: true }],
        },
      },
    ]);
    const after = inventory('2', [
      { name: 'mixed', type: 'array', required: true, items: { type: 'union' } },
      { name: 'pair', type: 'array', required: true, items: { type: 'tuple' } },
      { name: 'opaque', type: 'array', required: true, items: { type: 'unavailable' } },
      {
        name: 'known',
        type: 'array',
        required: true,
        items: { type: 'object', properties: [] },
      },
    ]);

    expect(compareLogArrayElementContracts({ before, after })).toEqual({
      validatorVersion: LOG_ARRAY_ELEMENT_CONTRACTS_VERSION,
      beforeVersion: '1',
      afterVersion: '2',
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [
        {
          code: 'removed-required-field',
          event: 'request',
          path: ['known', ARRAY_ELEMENT_PATH_SEGMENT, 'id'],
        },
        {
          code: 'inconclusive',
          reason: 'unsupported-union',
          event: 'request',
          path: ['mixed', ARRAY_ELEMENT_PATH_SEGMENT],
        },
        {
          code: 'inconclusive',
          reason: 'unavailable-schema',
          event: 'request',
          path: ['opaque', ARRAY_ELEMENT_PATH_SEGMENT],
        },
        {
          code: 'inconclusive',
          reason: 'heterogeneous-tuple',
          event: 'request',
          path: ['pair', ARRAY_ELEMENT_PATH_SEGMENT],
        },
      ],
    });
  });

  it('returns inconclusive when either snapshot is incomplete', () => {
    const partial = inventory('1', [], false);
    const complete = inventory('2', []);

    expect(compareLogArrayElementContracts({ before: partial, after: complete })).toEqual({
      validatorVersion: LOG_ARRAY_ELEMENT_CONTRACTS_VERSION,
      beforeVersion: '1',
      afterVersion: '2',
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive', reason: 'incomplete-snapshot' }],
    });
  });

  it('reports removed required arrays once and skips their descendants', () => {
    const before = inventory('1', [
      {
        name: 'items',
        type: 'array',
        required: true,
        items: {
          type: 'object',
          properties: [{ name: 'id', type: 'string', required: true }],
        },
      },
    ]);
    const after = inventory('2', []);

    expect(compareLogArrayElementContracts({ before, after }).diagnostics).toEqual([
      { code: 'removed-required-field', event: 'request', path: ['items'] },
    ]);
  });

  it('walks nested arrays of objects while preserving each array boundary', () => {
    const before = inventory('1', [
      {
        name: 'groups',
        type: 'array',
        required: true,
        items: {
          type: 'object',
          properties: [
            {
              name: 'rows',
              type: 'array',
              required: true,
              items: {
                type: 'object',
                properties: [{ name: 'value', type: 'number', required: true }],
              },
            },
          ],
        },
      },
    ]);
    const after = inventory('2', [
      {
        name: 'groups',
        type: 'array',
        required: true,
        items: {
          type: 'object',
          properties: [
            {
              name: 'rows',
              type: 'array',
              required: true,
              items: {
                type: 'object',
                properties: [{ name: 'value', type: 'string', required: true }],
              },
            },
          ],
        },
      },
    ]);

    expect(compareLogArrayElementContracts({ before, after }).diagnostics).toEqual([
      {
        code: 'changed-field-type',
        event: 'request',
        path: ['groups', '[]', 'rows', '[]', 'value'],
        beforeType: 'number',
        afterType: 'string',
      },
    ]);
  });

  it('rejects duplicate names, malformed array declarations and excessive depth', () => {
    const duplicateNames = inventory('1', [
      {
        name: 'items',
        type: 'array',
        required: true,
        items: {
          type: 'object',
          properties: [
            { name: 'id', type: 'string', required: true },
            { name: 'id', type: 'string', required: true },
          ],
        },
      },
    ]);
    expect(() =>
      compareLogArrayElementContracts({ before: duplicateNames, after: duplicateNames }),
    ).toThrow('invalid input');

    const malformed = inventory('1', [
      {
        name: 'items',
        type: 'array',
        required: true,
        items: { type: 'object' } as never,
      },
    ]);
    expect(() => compareLogArrayElementContracts({ before: malformed, after: malformed })).toThrow(
      'invalid input',
    );

    let fields: LogArrayElementInventory['contract']['events'][number]['fields'] = [
      { name: 'leaf', type: 'string', required: true },
    ];
    for (let i = 0; i < 6; i += 1) {
      fields = [
        {
          name: `arr${i}`,
          type: 'array',
          required: true,
          items: { type: 'object', properties: fields },
        },
      ];
    }
    const tooDeep = inventory('1', fields);
    expect(() => compareLogArrayElementContracts({ before: tooDeep, after: tooDeep })).toThrow(
      'invalid input',
    );
  });
});
