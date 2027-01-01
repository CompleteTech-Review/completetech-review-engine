import { describe, expect, it, vi } from 'vitest';
import {
  MODEL_DEPENDENT_PROPERTY_CAPACITY_VERSION,
  compareModelDependentPropertyCapacity as compare,
} from '../src/model-dependent-property-capacity.js';

const leaf = { type: 'string' };
const object = (properties: Record<string, unknown>, options: Record<string, unknown> = {}) => ({
  type: 'object',
  properties,
  ...options,
});
const schema = (options: Record<string, unknown> = {}) =>
  object({ a: leaf, b: leaf, c: leaf, d: leaf }, options);

const inconclusive = {
  validatorVersion: '1.0.0',
  status: 'inconclusive',
  evidenceLevel: 'model_inferred',
  diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
};

describe('ModelGuard dependent property capacity', () => {
  it('counts a diamond once and reports only the trigger that crosses the lowered cap', () => {
    const dependentRequired = { c: ['d'], a: ['c', 'b'], b: ['d'] };
    const equal = schema({ dependentRequired, maxProperties: 4 });
    const lower = schema({ dependentRequired, maxProperties: 3 });
    expect(compare(schema({ dependentRequired, maxProperties: 5 }), equal).diagnostics).toEqual([]);
    expect(MODEL_DEPENDENT_PROPERTY_CAPACITY_VERSION).toBe('1.0.0');
    expect(compare(equal, lower)).toEqual({
      validatorVersion: MODEL_DEPENDENT_PROPERTY_CAPACITY_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'newly-impossible-trigger',
          path: [],
          trigger: 'a',
          minimumProperties: 4,
          maxProperties: 3,
          witness: [
            { property: 'a', requiredBy: null },
            { property: 'b', requiredBy: 'a' },
            { property: 'c', requiredBy: 'a' },
            { property: 'd', requiredBy: 'b' },
          ],
          witnessTruncated: false,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
    const reordered = schema({
      maxProperties: 3,
      dependentRequired: { a: ['b', 'c'], b: ['d'], c: ['d'] },
    });
    expect(compare(equal, reordered)).toEqual(compare(equal, lower));
    expect(compare(lower, reordered).diagnostics).toEqual([]);
    expect(compare(lower, equal).diagnostics).toEqual([]);
  });

  it('terminates on cycles and self edges, and ignores a removed dependency', () => {
    const chain = schema({ maxProperties: 2, dependentRequired: { a: ['a', 'b'], b: ['c'] } });
    const cycle = schema({ maxProperties: 2, dependentRequired: { a: ['b'], b: ['c'], c: ['a'] } });
    expect(compare(schema(), cycle).diagnostics).toMatchObject(
      ['a', 'b', 'c'].map((trigger) => ({ trigger, minimumProperties: 3 })),
    );
    expect(compare(chain, cycle).diagnostics).toMatchObject([{ trigger: 'b' }, { trigger: 'c' }]);
    expect(compare(cycle, chain).diagnostics).toEqual([]);
    expect(compare(chain, schema()).diagnostics).toEqual([]);
  });

  it('counts the required closure and the optional trigger together without double counting', () => {
    const base = {
      required: ['a'],
      dependentRequired: { a: ['b'], b: ['a'], c: ['b'] },
      maxProperties: 3,
    };
    const after = schema({
      ...base,
      dependentRequired: { ...base.dependentRequired, c: ['b', 'd'] },
    });
    expect(compare(schema(base), after).diagnostics).toMatchObject([
      { trigger: 'c', minimumProperties: 4, maxProperties: 3 },
    ]);
    expect(compare(after, schema(base)).diagnostics).toEqual([]);
  });

  it('reports one base conflict when an already required trigger forces too many companions', () => {
    const before = schema({ required: ['a'], maxProperties: 2 });
    const after = schema({
      required: ['a'],
      maxProperties: 2,
      dependentRequired: { a: ['b'], b: ['c'] },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'newly-impossible-base',
        path: [],
        minimumProperties: 3,
        maxProperties: 2,
        witness: [
          { property: 'a', requiredBy: null },
          { property: 'b', requiredBy: 'a' },
          { property: 'c', requiredBy: 'b' },
        ],
        witnessTruncated: false,
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(compare(after, after).diagnostics).toEqual([]);
    expect(compare(after, before).diagnostics).toEqual([]);
  });

  it('distinguishes a new base conflict from a previously impossible optional field', () => {
    const options = { maxProperties: 1, dependentRequired: { a: ['b'] } };
    const optional = schema(options);
    const required = schema({ ...options, required: ['a'] });
    expect(compare(optional, required).diagnostics).toMatchObject([
      { code: 'newly-impossible-base', minimumProperties: 2, maxProperties: 1 },
    ]);
    expect(compare(required, optional).diagnostics).toEqual([]);
  });

  it('keeps the trigger dependency visible even with many required names', () => {
    const required = Array.from({ length: 16 }, (_, i) => 'p' + i);
    const properties = Object.fromEntries([...required, 'a', 'b'].map((name) => [name, leaf]));
    const before = object(properties, { required, maxProperties: 17 });
    const after = { ...before, dependentRequired: { a: ['b'] } };
    const [diagnostic] = compare(before, after).diagnostics;
    expect(diagnostic).toMatchObject({
      trigger: 'a',
      minimumProperties: 18,
      witness: expect.arrayContaining([{ property: 'b', requiredBy: 'a' }]),
      witnessTruncated: true,
    });
  });

  it('checks even independent optional names when the base fills the cap', () => {
    const before = schema({ required: ['a'], dependentRequired: { a: ['b'] } });
    expect(compare(before, { ...before, maxProperties: 2 }).diagnostics).toMatchObject([
      { trigger: 'c', minimumProperties: 3 },
      { trigger: 'd', minimumProperties: 3 },
    ]);
  });

  it('compares retained paths and names in segment order, including a zero cap', () => {
    const before = object({ z: leaf, a: leaf, removed: leaf });
    const after = object({ z: leaf, a: leaf, added: leaf }, { maxProperties: 0 });
    const wrap = (child: unknown) => object({ 'x.y': child, x: object({ y: child }) });
    expect(compare(wrap(before), wrap(after)).diagnostics).toMatchObject([
      { path: ['x', 'y'], trigger: 'a' },
      { path: ['x', 'y'], trigger: 'z' },
      { path: ['x.y'], trigger: 'a' },
      { path: ['x.y'], trigger: 'z' },
    ]);
    expect(compare(object({}), wrap(after)).diagnostics).toEqual([]);
  });

  it('bounds the witness without truncating the count or mutating the inputs', () => {
    const names = Array.from({ length: 1000 }, (_, index) => 'p' + index);
    const properties = Object.fromEntries(names.map((name) => [name, leaf]));
    const targets = Object.freeze(names.slice(1));
    const before = object(properties, { dependentRequired: { p0: targets } });
    const after = Object.freeze({ ...before, maxProperties: 999 });
    const result = compare(before, after);
    expect(result.diagnostics).toMatchObject([
      { trigger: 'p0', minimumProperties: 1000, witnessTruncated: true },
    ]);
    const [diagnostic] = result.diagnostics;
    if (diagnostic?.code !== 'newly-impossible-trigger') throw new Error('expected trigger');
    expect(diagnostic.witness).toHaveLength(16);
    expect(compare(before, after)).toEqual(result);
  });

  it.each([
    ['negative cap', { maxProperties: -1 }],
    ['fractional cap', { maxProperties: 1.5 }],
    ['unsafe cap', { maxProperties: Number.MAX_SAFE_INTEGER + 1 }],
    ['string cap', { maxProperties: '2' }],
    ['duplicate required', { required: ['a', 'a'] }],
    ['unknown required', { required: ['other'] }],
    ['unknown trigger', { dependentRequired: { other: [] } }],
    ['unknown target', { dependentRequired: { a: ['other'] } }],
    ['duplicate targets', { dependentRequired: { a: ['b', 'b'] } }],
    ['non-array targets', { dependentRequired: { a: 'b' } }],
    ['composition', { allOf: [schema()] }],
    ['reference', { $ref: '#/item' }],
    ['schema dependencies', { dependentSchemas: {} }],
    ['sparse array', { required: Array(1) }],
  ] as const)('returns only inconclusive for %s on either side', (_label, options) => {
    const bad = object({ ...schema().properties, nested: schema(options) }, { maxProperties: 0 });
    expect(compare(schema(), bad)).toEqual(inconclusive);
    expect(compare(bad, schema())).toEqual(inconclusive);
  });

  it('discards earlier findings for an incompatible retained shape', () => {
    expect(compare(schema(), object({ a: leaf, b: schema() }, { maxProperties: 0 }))).toEqual(
      inconclusive,
    );
  });

  it('rejects cyclic, oversized and deeply nested input graphs', () => {
    const cyclic = schema();
    cyclic.properties.a = cyclic;
    let deep = schema();
    for (let i = 0; i < 6; i++) deep = object({ child: deep });
    const names = Array.from({ length: 1001 }, (_, i) => 'p' + i);
    const wide = object(Object.fromEntries(names.map((name) => [name, leaf])));
    const large = object(
      Object.fromEntries(
        names.slice(0, 1000).map((name) => [name, object({ x: schema(), y: schema() })]),
      ),
    );
    for (const invalid of [cyclic, deep, wide, large]) {
      expect(compare(schema(), invalid)).toEqual(inconclusive);
    }
  });

  it('never invokes schema accessors or proxy traps', () => {
    const read = vi.fn(() => 1);
    const accessor = Object.defineProperty(schema(), 'maxProperties', {
      enumerable: true,
      get: read,
    });
    expect(compare(schema(), accessor)).toEqual(inconclusive);
    expect(compare(new Proxy(schema(), { get: read }), schema())).toEqual(inconclusive);
    expect(read).not.toHaveBeenCalled();
  });
});
