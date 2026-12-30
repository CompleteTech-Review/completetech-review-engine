import { describe, expect, it } from 'vitest';
import {
  STRUCTURED_LOG_NESTED_FIELDS_VERSION,
  compareStructuredLogNestedFields,
  type StructuredLogNestedInventory,
} from '../src/structured-log-nested-fields.js';

const inventory = (
  version: string,
  fields: StructuredLogNestedInventory['contract']['events'][number]['fields'],
): StructuredLogNestedInventory => ({
  complete: true,
  contract: { version, events: [{ name: 'request', fields }] },
});

describe('structured log nested fields', () => {
  it('compares nested removals, optionality and primitive types with segment paths', () => {
    const before = inventory('1.0.0', [
      {
        name: 'context',
        type: 'object',
        required: true,
        properties: [
          { name: 'id', type: 'string', required: true },
          {
            name: 'meta',
            type: 'object',
            required: false,
            properties: [{ name: 'code', type: 'number', required: true }],
          },
          { name: 'state', type: 'string', required: true },
          { name: 'gone', type: 'boolean', required: true },
        ],
      },
    ]);
    const after = inventory('2.0.0', [
      {
        name: 'context',
        type: 'object',
        required: true,
        properties: [
          { name: 'id', type: 'string', required: false },
          { name: 'meta', type: 'object', required: false, properties: [] },
          { name: 'state', type: 'number', required: true },
        ],
      },
    ]);

    expect(compareStructuredLogNestedFields({ before, after })).toEqual({
      validatorVersion: STRUCTURED_LOG_NESTED_FIELDS_VERSION,
      beforeVersion: '1.0.0',
      afterVersion: '2.0.0',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      diagnostics: [
        { code: 'removed-required-field', event: 'request', path: ['context', 'gone'] },
        { code: 'required-became-optional', event: 'request', path: ['context', 'id'] },
        { code: 'removed-required-field', event: 'request', path: ['context', 'meta', 'code'] },
        {
          code: 'changed-field-type',
          event: 'request',
          path: ['context', 'state'],
          beforeType: 'string',
          afterType: 'number',
        },
      ],
    });
  });

  it('keeps dotted keys and repeated leaf names distinct and sorts by path segments', () => {
    const before = inventory('1', [
      {
        name: 'a.b',
        type: 'object',
        required: true,
        properties: [{ name: 'leaf', type: 'string', required: true }],
      },
      {
        name: 'a',
        type: 'object',
        required: true,
        properties: [
          {
            name: 'b',
            type: 'object',
            required: true,
            properties: [{ name: 'leaf', type: 'number', required: true }],
          },
        ],
      },
    ]);
    const after = inventory('2', [
      { name: 'a.b', type: 'object', required: true, properties: [] },
      {
        name: 'a',
        type: 'object',
        required: true,
        properties: [
          {
            name: 'b',
            type: 'object',
            required: true,
            properties: [{ name: 'leaf', type: 'boolean', required: true }],
          },
        ],
      },
    ]);

    expect(compareStructuredLogNestedFields({ before, after }).diagnostics).toEqual([
      {
        code: 'changed-field-type',
        event: 'request',
        path: ['a', 'b', 'leaf'],
        beforeType: 'number',
        afterType: 'boolean',
      },
      { code: 'removed-required-field', event: 'request', path: ['a.b', 'leaf'] },
    ]);
  });

  it('reports a removed parent once and ignores its removed descendants', () => {
    const before = inventory('1', [
      {
        name: 'parent',
        type: 'object',
        required: true,
        properties: [
          {
            name: 'child',
            type: 'object',
            required: true,
            properties: [{ name: 'leaf', type: 'string', required: true }],
          },
        ],
      },
    ]);
    const after = inventory('2', []);
    expect(compareStructuredLogNestedFields({ before, after }).diagnostics).toEqual([
      { code: 'removed-required-field', event: 'request', path: ['parent'] },
    ]);
  });

  it('rejects malformed children and excessive depth', () => {
    const malformed = inventory('1', [
      {
        name: 'box',
        type: 'object',
        required: true,
        properties: [{ name: 'x', type: 'object', required: true } as never],
      },
    ]);
    expect(() => compareStructuredLogNestedFields({ before: malformed, after: malformed })).toThrow(
      'invalid input',
    );

    let fields: StructuredLogNestedInventory['contract']['events'][number]['fields'] = [
      { name: 'end', type: 'string', required: true },
    ];
    for (let i = 0; i < 10; i += 1) {
      fields = [{ name: `level${i}`, type: 'object', required: true, properties: fields }];
    }
    const tooDeep = inventory('1', fields);
    expect(() => compareStructuredLogNestedFields({ before: tooDeep, after: tooDeep })).toThrow(
      'invalid input',
    );
  });

  it('preserves source versions and treats reordered unchanged contracts as equal', () => {
    const before = inventory('source-a', [
      {
        name: 'box',
        type: 'object',
        required: true,
        properties: [
          { name: 'z', type: 'number', required: true },
          { name: 'a', type: 'string', required: false },
        ],
      },
    ]);
    const after = inventory('source-b', [
      {
        name: 'box',
        type: 'object',
        required: true,
        properties: [
          { name: 'a', type: 'string', required: false },
          { name: 'z', type: 'number', required: true },
        ],
      },
    ]);
    const result = compareStructuredLogNestedFields({ before, after });
    expect(result.beforeVersion).toBe('source-a');
    expect(result.afterVersion).toBe('source-b');
    expect(result.diagnostics).toEqual([]);
  });
});
