import { describe, expect, it } from 'vitest';
import {
  compareLogFieldCardinality,
  type LogFieldCardinalityContract,
  type LogFieldCardinalityInventory,
} from '../src/log-field-cardinality.js';

const field = (
  name: string,
  cardinality: 'single' | 'repeated',
  elementType: 'string' | 'number' | 'boolean' = 'string',
  overrides: Partial<LogFieldCardinalityContract['events'][number]['fields'][number]> = {},
) => ({ name, cardinality, elementType, required: true, nullable: false, ...overrides });

const inventory = (
  version: string,
  events: LogFieldCardinalityContract['events'],
  status: LogFieldCardinalityInventory['status'] = 'complete',
): LogFieldCardinalityInventory => ({ status, contract: { version, events } });

const compare = (before: LogFieldCardinalityInventory, after: LogFieldCardinalityInventory) =>
  compareLogFieldCardinality({ before, after });

describe('structured log field cardinality delta', () => {
  it('reports single to repeated and repeated to single changes for matching element types', () => {
    const result = compare(
      inventory('1.0.0', [
        {
          name: 'checkout',
          fields: [field('tag', 'single'), field('attempts', 'repeated', 'number')],
        },
      ]),
      inventory('2.0.0', [
        {
          name: 'checkout',
          fields: [field('tag', 'repeated'), field('attempts', 'single', 'number')],
        },
      ]),
    );
    expect(result.status).toBe('complete');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-cardinality',
        event: 'checkout',
        field: 'attempts',
        beforeCardinality: 'repeated',
        afterCardinality: 'single',
      },
      {
        code: 'changed-cardinality',
        event: 'checkout',
        field: 'tag',
        beforeCardinality: 'single',
        afterCardinality: 'repeated',
      },
    ]);
  });

  it('keeps cardinality, element type, requiredness and nullability independent', () => {
    const result = compare(
      inventory('1', [{ name: 'event', fields: [field('value', 'single', 'string')] }]),
      inventory('2', [
        {
          name: 'event',
          fields: [field('value', 'repeated', 'number', { required: false, nullable: true })],
        },
      ]),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-cardinality',
        event: 'event',
        field: 'value',
        beforeCardinality: 'single',
        afterCardinality: 'repeated',
      },
      {
        code: 'changed-element-type',
        event: 'event',
        field: 'value',
        beforeType: 'string',
        afterType: 'number',
      },
    ]);
  });

  it('does not report unchanged cardinality or fields absent from either side', () => {
    const result = compare(
      inventory('1', [
        { name: 'kept', fields: [field('same', 'repeated')] },
        { name: 'removed', fields: [field('value', 'single')] },
      ]),
      inventory('2', [
        { name: 'kept', fields: [field('same', 'repeated'), field('added', 'single')] },
        { name: 'added', fields: [field('value', 'repeated')] },
      ]),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('scopes same field names to exact events and sorts regardless of inventory order', () => {
    const before = inventory('1', [
      { name: 'z.event', fields: [field('value', 'single')] },
      { name: 'a.event', fields: [field('value', 'single')] },
    ]);
    const after = inventory('2', [
      { name: 'z.event', fields: [field('value', 'repeated')] },
      { name: 'a.event', fields: [field('value', 'single')] },
    ]);
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'changed-cardinality',
        event: 'z.event',
        field: 'value',
        beforeCardinality: 'single',
        afterCardinality: 'repeated',
      },
    ]);
    expect(compare(before, after)).toEqual(
      compare(
        inventory('1', [...before.contract.events].reverse()),
        inventory('2', [...after.contract.events].reverse()),
      ),
    );
  });

  it('leaves incomplete and conflicting inventories unresolved', () => {
    for (const status of ['incomplete', 'conflicting'] as const) {
      expect(
        compare(
          inventory('1', [{ name: 'event', fields: [field('value', 'single')] }], status),
          inventory('2', [{ name: 'event', fields: [field('value', 'repeated')] }]),
        ),
      ).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive', side: 'before', reason: status }],
      });
    }
  });

  it('rejects malformed and duplicate normalized declarations without echoing input', () => {
    const invalid: unknown[] = [
      inventory('1', [{ name: 'event', fields: [field('value', 'many' as 'single')] }]),
      inventory('1', [
        { name: 'event', fields: [field('value', 'single'), field('value', 'repeated')] },
      ]),
      inventory('1', [{ name: 'event', fields: [field('value', 'single', 'object' as 'string')] }]),
    ];
    for (const bad of invalid)
      expect(() =>
        compareLogFieldCardinality({ before: bad as never, after: inventory('2', []) }),
      ).toThrow('invalid input');
  });
});
