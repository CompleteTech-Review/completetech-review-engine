import { describe, expect, it } from 'vitest';
import {
  compareStructuredLogNestedFields,
  type StructuredLogNestedField,
  type StructuredLogNestedInventory,
} from '../src/structured-log-nested-fields.js';

const inventory = (
  version: string,
  fields: readonly StructuredLogNestedField[],
  complete = true,
): StructuredLogNestedInventory => ({
  complete,
  contract: { version, events: [{ name: 'request', fields }] },
});

describe('structured log object kind changes', () => {
  it('reports primitive to optional object at the exact path and suppresses child removals', () => {
    const before = inventory('v1', [
      {
        name: 'context',
        type: 'object',
        required: true,
        properties: [{ name: 'kind', type: 'string', required: true }],
      },
      { name: 'unrelated', type: 'string', required: true },
    ]);
    const after = inventory('v2', [
      { name: 'unrelated', type: 'number', required: true },
      {
        name: 'context',
        type: 'object',
        required: true,
        properties: [
          {
            name: 'kind',
            type: 'object',
            required: false,
            properties: [{ name: 'new', type: 'boolean', required: true }],
          },
        ],
      },
    ]);

    expect(compareStructuredLogNestedFields({ before, after }).diagnostics).toEqual([
      {
        code: 'changed-container-type',
        event: 'request',
        path: ['context', 'kind'],
        beforeType: 'string',
        afterType: 'object',
        beforeVersion: 'v1',
        afterVersion: 'v2',
      },
      { code: 'required-became-optional', event: 'request', path: ['context', 'kind'] },
      {
        code: 'changed-field-type',
        event: 'request',
        path: ['unrelated'],
        beforeType: 'string',
        afterType: 'number',
      },
    ]);
  });

  it('reports object to primitive without child removals and distinguishes dotted and nested paths', () => {
    const before = inventory('before', [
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
    const after = inventory('after', [
      { name: 'a.b', type: 'string', required: true },
      {
        name: 'a',
        type: 'object',
        required: true,
        properties: [{ name: 'b', type: 'boolean', required: true }],
      },
    ]);

    expect(compareStructuredLogNestedFields({ before, after }).diagnostics).toEqual([
      {
        code: 'changed-container-type',
        event: 'request',
        path: ['a', 'b'],
        beforeType: 'object',
        afterType: 'boolean',
        beforeVersion: 'before',
        afterVersion: 'after',
      },
      {
        code: 'changed-container-type',
        event: 'request',
        path: ['a.b'],
        beforeType: 'object',
        afterType: 'string',
        beforeVersion: 'before',
        afterVersion: 'after',
      },
    ]);
  });

  it('returns inconclusive for incomplete inventories and validates malformed inventories first', () => {
    const partial = inventory('partial', [], false);
    const complete = inventory('complete', []);
    expect(compareStructuredLogNestedFields({ before: partial, after: complete })).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });

    const malformed = inventory('bad', [
      { name: 'box', type: 'object', required: true } as StructuredLogNestedField,
    ]);
    expect(() => compareStructuredLogNestedFields({ before: malformed, after: partial })).toThrow(
      'invalid input',
    );
  });

  it('is deterministic when event and field declarations are reordered', () => {
    const before = inventory('before', [
      { name: 'z', type: 'string', required: true },
      { name: 'a', type: 'object', required: true, properties: [] },
    ]);
    const after = inventory('after', [
      { name: 'a', type: 'number', required: true },
      { name: 'z', type: 'boolean', required: true },
    ]);
    const reordered = inventory('after', [
      { name: 'z', type: 'boolean', required: true },
      { name: 'a', type: 'number', required: true },
    ]);

    expect(compareStructuredLogNestedFields({ before, after }).diagnostics).toEqual(
      compareStructuredLogNestedFields({ before, after: reordered }).diagnostics,
    );
  });
});
