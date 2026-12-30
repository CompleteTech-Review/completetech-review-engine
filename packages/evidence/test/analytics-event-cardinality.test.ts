import { describe, expect, it } from 'vitest';
import {
  ANALYTICS_EVENT_CARDINALITY_VERSION,
  compareAnalyticsEventCardinality,
  type AnalyticsCardinalityEventDeclaration,
  type AnalyticsCardinalityPropertyDeclaration,
} from '../src/analytics-event-cardinality.js';

const loc = (file = 'src/events.ts', line = 10) => ({ file, line });

const prop = (
  path: string,
  cardinality: 'scalar' | 'array' | 'unknown' = 'scalar',
  options: {
    itemType?: string;
    required?: boolean;
    file?: string;
    line?: number;
  } = {},
): AnalyticsCardinalityPropertyDeclaration => ({
  path,
  cardinality,
  ...(options.itemType !== undefined ? { itemType: options.itemType } : {}),
  required: options.required ?? true,
  location: loc(options.file, options.line),
});

const event = (
  name: string,
  properties: readonly AnalyticsCardinalityPropertyDeclaration[] = [prop('id', 'scalar')],
): AnalyticsCardinalityEventDeclaration => ({
  name,
  properties,
});

const inventory = (...events: readonly AnalyticsCardinalityEventDeclaration[]) => ({
  complete: true,
  events,
});

const compare = (before: unknown, after: unknown) =>
  compareAnalyticsEventCardinality({ before: before as never, after: after as never });

describe('analytics event cardinality', () => {
  it('returns no findings for unchanged and reordered inventories', () => {
    const before = inventory(
      event('checkout', [
        prop('cart.items', 'array', { itemType: 'string', file: 'src/a.ts', line: 12 }),
        prop('id', 'scalar', { file: 'src/a.ts', line: 5 }),
      ]),
      event('signup', [prop('source', 'scalar', { required: false, file: 'src/b.ts', line: 3 })]),
    );
    const after = inventory(
      event('signup', [prop('source', 'scalar', { required: false, file: 'src/b.ts', line: 8 })]),
      event('checkout', [
        prop('id', 'scalar', { file: 'src/a.ts', line: 9 }),
        prop('cart.items', 'array', { itemType: 'string', file: 'src/a.ts', line: 20 }),
      ]),
    );

    expect(compare(before, after)).toEqual({
      validatorVersion: ANALYTICS_EVENT_CARDINALITY_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('identifies scalar becoming array, array becoming scalar, and incompatible array item changes', () => {
    const before = inventory(
      event('checkout', [
        prop('coupon', 'scalar', { file: 'src/before.ts', line: 10 }),
        prop('tags', 'array', { itemType: 'string', file: 'src/before.ts', line: 11 }),
        prop('scores', 'array', { itemType: 'number', file: 'src/before.ts', line: 12 }),
      ]),
    );
    const after = inventory(
      event('checkout', [
        prop('coupon', 'array', { itemType: 'string', file: 'src/after.ts', line: 20 }),
        prop('tags', 'scalar', { file: 'src/after.ts', line: 21 }),
        prop('scores', 'array', { itemType: 'string', file: 'src/after.ts', line: 22 }),
      ]),
    );

    expect(compare(before, after)).toEqual({
      validatorVersion: ANALYTICS_EVENT_CARDINALITY_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'scalar-became-array',
          event: 'checkout',
          path: 'coupon',
          beforeLocation: loc('src/before.ts', 10),
          afterLocation: loc('src/after.ts', 20),
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'incompatible-array-item-type',
          event: 'checkout',
          path: 'scores',
          beforeItemType: 'number',
          afterItemType: 'string',
          beforeLocation: loc('src/before.ts', 12),
          afterLocation: loc('src/after.ts', 22),
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'array-became-scalar',
          event: 'checkout',
          path: 'tags',
          beforeLocation: loc('src/before.ts', 11),
          afterLocation: loc('src/after.ts', 21),
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('separates unknown shape metadata from definite mismatches', () => {
    const before = inventory(
      event('checkout', [
        prop('definite', 'scalar', { line: 1 }),
        prop('missing_cardinality', 'unknown', { line: 2 }),
        prop('missing_item_type', 'array', { line: 3 }),
        prop('unknown_item_type', 'array', { itemType: 'unknown', line: 4 }),
      ]),
    );
    const after = inventory(
      event('checkout', [
        prop('definite', 'array', { itemType: 'string', line: 11 }),
        prop('missing_cardinality', 'array', { itemType: 'string', line: 12 }),
        prop('missing_item_type', 'array', { itemType: 'string', line: 13 }),
        prop('unknown_item_type', 'array', { itemType: 'number', line: 14 }),
      ]),
    );

    const result = compare(before, after);
    expect(result.status).toBe('inconclusive');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.diagnostics).toEqual([
      {
        code: 'scalar-became-array',
        event: 'checkout',
        path: 'definite',
        beforeLocation: loc('src/events.ts', 1),
        afterLocation: loc('src/events.ts', 11),
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unknown-shape-metadata',
        event: 'checkout',
        path: 'missing_cardinality',
        reason: 'unknown-cardinality',
        beforeLocation: loc('src/events.ts', 2),
        afterLocation: loc('src/events.ts', 12),
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unknown-shape-metadata',
        event: 'checkout',
        path: 'missing_item_type',
        reason: 'unknown-item-type',
        beforeLocation: loc('src/events.ts', 3),
        afterLocation: loc('src/events.ts', 13),
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unknown-shape-metadata',
        event: 'checkout',
        path: 'unknown_item_type',
        reason: 'unknown-item-type',
        beforeLocation: loc('src/events.ts', 4),
        afterLocation: loc('src/events.ts', 14),
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('compares nested properties independently and tracks identical names per event', () => {
    const before = inventory(
      event('order_created', [
        prop('id', 'scalar', { line: 1 }),
        prop('cart.items.sku', 'scalar', { line: 2 }),
        prop('cart.items.tags', 'array', { itemType: 'string', line: 3 }),
      ]),
      event('order_refunded', [prop('id', 'scalar', { line: 4 })]),
    );
    const after = inventory(
      event('order_refunded', [prop('id', 'array', { itemType: 'string', line: 14 })]),
      event('order_created', [
        prop('id', 'scalar', { line: 11 }),
        prop('cart.items.sku', 'array', { itemType: 'string', line: 12 }),
        prop('cart.items.tags', 'array', { itemType: 'string', line: 13 }),
      ]),
    );

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'scalar-became-array',
        event: 'order_created',
        path: 'cart.items.sku',
        beforeLocation: loc('src/events.ts', 2),
        afterLocation: loc('src/events.ts', 12),
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'scalar-became-array',
        event: 'order_refunded',
        path: 'id',
        beforeLocation: loc('src/events.ts', 4),
        afterLocation: loc('src/events.ts', 14),
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('checks optional fields for shape changes without flagging new or removed fields', () => {
    const before = inventory(
      event('removed_event', [prop('id', 'scalar')]),
      event('checkout', [
        prop('note', 'scalar', { required: false, line: 1 }),
        prop('legacy', 'scalar', { required: false, line: 2 }),
      ]),
    );
    const after = inventory(
      event('new_event', [prop('id', 'array', { itemType: 'string' })]),
      event('checkout', [
        prop('note', 'array', { itemType: 'string', required: false, line: 11 }),
        prop('new_field', 'array', { itemType: 'number', required: false, line: 12 }),
      ]),
    );

    expect(compare(before, after)).toEqual({
      validatorVersion: ANALYTICS_EVENT_CARDINALITY_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'scalar-became-array',
          event: 'checkout',
          path: 'note',
          beforeLocation: loc('src/events.ts', 1),
          afterLocation: loc('src/events.ts', 11),
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('marks partial inventories inconclusive without speculative diagnostics', () => {
    const partial = {
      complete: false,
      events: [event('checkout', [prop('coupon', 'array', { itemType: 'string' })])],
    };
    const full = inventory(event('checkout', [prop('coupon', 'scalar')]));

    expect(compare(full, partial)).toEqual({
      validatorVersion: ANALYTICS_EVENT_CARDINALITY_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'incomplete-inventory',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
    expect(compare(partial, full).status).toBe('inconclusive');
  });

  it('validates both sides even when one inventory is incomplete', () => {
    const incomplete = { complete: false, events: [] };
    const invalid = {
      complete: true,
      events: [event('checkout', [prop('bad..path', 'scalar')])],
    };
    expect(() => compare(incomplete, invalid)).toThrow('invalid property path');
  });

  it('rejects duplicate declarations, invalid identifiers/paths/locations, itemType on scalar, and oversized inputs', () => {
    const valid = inventory(event('checkout'));

    for (const bad of [
      inventory(event('checkout'), event('checkout')),
      inventory(event('bad name')),
      inventory(event('checkout', [prop('id'), prop('id')])),
      inventory(event('checkout', [prop('a..b')])),
      inventory(event('checkout', [prop('.leading')])),
      inventory(event('checkout', [prop('trailing.')])),
      inventory(event('checkout', [prop('id', 'scalar', { itemType: 'string' })])),
      inventory(event('checkout', [prop('id', 'array', { itemType: 'string;payload' })])),
      inventory(event('checkout', [prop('id', 'scalar', { file: '/abs/path.ts' })])),
      inventory(event('checkout', [prop('id', 'scalar', { file: '../escape.ts' })])),
      inventory(event('checkout', [prop('id', 'scalar', { file: 'src\\win.ts' })])),
      inventory(event('checkout', [prop('id', 'scalar', { file: 'C:/drive.ts' })])),
      inventory(event('checkout', [prop('id', 'scalar', { file: 'src/\nfile.ts' })])),
      inventory(event('checkout', [prop('id', 'scalar', { line: 0 })])),
      inventory(event('checkout', [prop('id', 'scalar', { line: 1.5 })])),
      inventory(event('checkout', [prop('id', 'scalar', { line: 1_000_001 })])),
    ]) {
      expect(() => compare(valid, bad)).toThrow();
    }

    const deepPath = Array.from({ length: 17 }, (_, i) => `p${i}`).join('.');
    expect(() => compare(valid, inventory(event('checkout', [prop(deepPath)])))).toThrow(
      'invalid or oversized input',
    );
    expect(() =>
      compare(valid, inventory(...Array.from({ length: 1001 }, (_, i) => event(`event_${i}`)))),
    ).toThrow('invalid or oversized input');
    expect(() =>
      compare(
        valid,
        inventory(
          event(
            'checkout',
            Array.from({ length: 10_001 }, (_, i) => prop(`p_${i}`)),
          ),
        ),
      ),
    ).toThrow('invalid or oversized input');
  });

  it('is deterministic, does not mutate inputs, and never retains payload values', () => {
    const before = {
      complete: true,
      events: [
        event('z', [
          {
            ...prop('id', 'scalar', { file: 'src/z.ts', line: 3 }),
            payloadValue: 'secret-before-value',
          } as AnalyticsCardinalityPropertyDeclaration,
        ]),
        event('a', [prop('id', 'scalar', { file: 'src/a.ts', line: 1 })]),
      ],
    };
    const after = {
      complete: true,
      events: [
        event('a', [prop('id', 'array', { itemType: 'string', file: 'src/a.ts', line: 2 })]),
        event('z', [
          {
            ...prop('id', 'array', { itemType: 'number', file: 'src/z.ts', line: 4 }),
            payloadValue: 'secret-after-value',
          } as AnalyticsCardinalityPropertyDeclaration,
        ]),
      ],
    };
    const snapshot = structuredClone({ before, after });
    const result = compare(before, after);
    const reversed = compare(
      { complete: true, events: before.events.slice().reverse() },
      { complete: true, events: after.events.slice().reverse() },
    );

    expect(result).toEqual(reversed);
    expect({ before, after }).toEqual(snapshot);
    expect(JSON.stringify(result)).not.toContain('secret-before-value');
    expect(JSON.stringify(result)).not.toContain('secret-after-value');
    expect(result.evidenceLevel).toBe('model_inferred');
  });
});
