import { describe, expect, it } from 'vitest';
import {
  ANALYTICS_PROPERTY_CARDINALITY_FIT_VERSION,
  checkAnalyticsPropertyCardinalityFit,
} from '../src/analytics-property-cardinality-fit.js';

type TestProperty = { name: string; minItems?: number; maxItems?: number };
const contract = (
  event: string,
  schemaVersion = 'v1',
  properties: TestProperty[] = [{ name: 'items', minItems: 0, maxItems: 4 }],
) => ({ event, schemaVersion, properties });
const schema = (...events: ReturnType<typeof contract>[]) => ({ complete: true, events });
const producer = (
  options: {
    event?: string;
    version?: string;
    property?: string;
    cardinality?: object;
    line?: number;
  } = {},
) => ({
  event: options.event ?? 'cart_viewed',
  schemaVersion: options.version ?? 'v1',
  path: 'src/cart.ts',
  line: options.line ?? 12,
  arrays: [{ property: options.property ?? 'items', ...(options.cardinality ?? { length: 2 }) }],
});
const run = (inventory: unknown, producers: unknown) =>
  checkAnalyticsPropertyCardinalityFit({
    schema: inventory as never,
    producers: producers as never,
  });

describe('analytics property cardinality fit', () => {
  it('accepts empty arrays and exact declared endpoints', () => {
    const result = run(schema(contract('cart_viewed')), [
      producer({ cardinality: { length: 0 } }),
      producer({ line: 13, cardinality: { length: 4 } }),
    ]);
    expect(result).toEqual({
      validatorVersion: ANALYTICS_PROPERTY_CARDINALITY_FIT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('distinguishes wholly incompatible known lengths from partially incompatible intervals', () => {
    const result = run(schema(contract('cart_viewed')), [
      producer({ cardinality: { length: 5 } }),
      producer({ line: 13, cardinality: { lengthRange: { min: 3, max: 6 } } }),
      producer({ line: 14, cardinality: { lengthRange: { min: 5, max: 8 } } }),
      producer({ line: 15, cardinality: { lengthRange: { min: 0, max: 5 } } }),
    ]);
    expect(result.diagnostics).toEqual([
      {
        code: 'array-cardinality-incompatible',
        event: 'cart_viewed',
        schemaVersion: 'v1',
        property: 'items',
        producerRange: { min: 5, max: 5 },
        declaredRange: { min: 0, max: 4 },
        path: 'src/cart.ts',
        line: 12,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'array-cardinality-incompatible',
        event: 'cart_viewed',
        schemaVersion: 'v1',
        property: 'items',
        producerRange: { min: 5, max: 8 },
        declaredRange: { min: 0, max: 4 },
        path: 'src/cart.ts',
        line: 14,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'array-cardinality-partially-incompatible',
        event: 'cart_viewed',
        schemaVersion: 'v1',
        property: 'items',
        producerRange: { min: 3, max: 6 },
        declaredRange: { min: 0, max: 4 },
        path: 'src/cart.ts',
        line: 13,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'array-cardinality-partially-incompatible',
        event: 'cart_viewed',
        schemaVersion: 'v1',
        property: 'items',
        producerRange: { min: 0, max: 5 },
        declaredRange: { min: 0, max: 4 },
        path: 'src/cart.ts',
        line: 15,
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.status).toBe('complete');
  });

  it('matches by event and schema version and is insensitive to declaration order', () => {
    const events = [
      contract('cart_viewed', 'v1', [
        { name: 'items', minItems: 1, maxItems: 3 },
        { name: 'labels', maxItems: 2 },
      ]),
      contract('cart_viewed', 'v2', [{ name: 'items', maxItems: 8 }]),
    ];
    const reordered = [
      contract('cart_viewed', 'v2', [{ name: 'items', maxItems: 8 }]),
      contract('cart_viewed', 'v1', [
        { name: 'labels', maxItems: 2 },
        { name: 'items', minItems: 1, maxItems: 3 },
      ]),
    ];
    const sites = [
      producer({ cardinality: { length: 0 } }),
      producer({ version: 'v2', line: 13, cardinality: { length: 6 } }),
    ];
    expect(run(schema(...events), sites)).toEqual(run(schema(...reordered), sites));
    expect(run(schema(...events), sites).diagnostics).toHaveLength(1);
  });

  it('reports renamed events and missing versions as inconclusive without guessing', () => {
    const result = run(schema(contract('cart_viewed')), [
      producer({ event: 'cart_opened' }),
      producer({ version: 'v2', line: 13 }),
    ]);
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.map((item) => item.code === 'inconclusive' && item.reason)).toEqual([
      'missing-schema',
      'missing-schema',
    ]);
    expect(JSON.stringify(result)).not.toContain('length":2');
  });

  it('marks unsupported dynamic cardinalities and incomplete schemas inconclusive', () => {
    const dynamic = run(schema(contract('cart_viewed')), [
      producer({ cardinality: { dynamic: true } }),
    ]);
    expect(dynamic).toMatchObject({
      status: 'inconclusive',
      diagnostics: [
        { code: 'inconclusive', reason: 'dynamic-cardinality', evidenceLevel: 'model_inferred' },
      ],
    });
    const partial = run({ complete: false, events: [contract('cart_viewed')] }, [producer()]);
    expect(partial).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive', reason: 'incomplete-schema' }],
    });
  });

  it('rejects malformed intervals and duplicate retained sites', () => {
    expect(() =>
      run(schema(contract('cart_viewed')), [
        producer({ cardinality: { lengthRange: { min: 4, max: 2 } } }),
      ]),
    ).toThrow('invalid emitted array cardinality');
    expect(() => run(schema(contract('cart_viewed')), [producer(), producer()])).toThrow(
      'duplicate producer site',
    );
  });
});
