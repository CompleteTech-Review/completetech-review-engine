import { describe, expect, it } from 'vitest';
import { compareModelOutputRequiredNameFit as compare } from '../src/model-output-required-name-fit.js';

const leaf = { type: 'string' };
const object = (
  properties: Record<string, unknown>,
  required: string[] = [],
  names?: string[],
) => ({
  type: 'object',
  properties,
  required,
  ...(names === undefined ? {} : { propertyNames: { enum: names } }),
});
const complete = (...paths: string[][]) => ({
  validatorVersion: '1.0.0',
  status: 'complete',
  evidenceLevel: 'model_inferred',
  diagnostics: paths.map((path) => ({
    code: 'newly-impossible-required-name',
    path,
    evidenceLevel: 'model_inferred',
  })),
});
const inconclusive = {
  ...complete(),
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
};

describe('ModelGuard required property name fit', () => {
  it('detects loss of an exact name even with more allowed names than minProperties', () => {
    const properties = { ID: leaf, id: leaf, other: leaf };
    const before = { ...object(properties, ['ID'], ['id', 'ID', 'other']), minProperties: 1 };
    const after = { ...before, propertyNames: { type: 'string', enum: ['other', 'id'] } };
    expect(compare(before, after)).toEqual(complete(['ID']));
    expect(compare(after, before)).toEqual(complete());
  });

  it('reports only newly required forbidden names, including new declarations on a matched object', () => {
    const before = object({ old: leaf, next: leaf, optional: leaf }, ['old'], ['allowed']);
    const after = {
      ...before,
      properties: { ...before.properties, added: leaf },
      required: ['next', 'old', 'added'],
    };
    expect(compare(before, after)).toEqual(complete(['added'], ['next']));
    expect(compare(before, before)).toEqual(complete());
  });

  it('ignores optional leaves, reordered sets and unrelated capacity changes', () => {
    const properties = { a: leaf, b: leaf, optional: leaf };
    const before = object(properties, ['b', 'a'], ['a', 'b']);
    const after = object(properties, ['a', 'b'], ['b', 'a']);
    expect(compare(before, after)).toEqual(complete());
    expect(compare(before, { ...after, minProperties: 3 })).toEqual(complete());
    expect(
      compare(before, { ...before, required: [], propertyNames: { enum: ['other'] } }),
    ).toEqual(complete());
  });

  it('treats enum entries as a set and checks membership even in a same-size replacement', () => {
    const before = object({ id: leaf, ID: leaf }, ['id'], ['unused', 'id']);
    expect(
      compare(before, { ...before, propertyNames: { enum: ['ID', 'unused', 'unused'] } }),
    ).toEqual(complete(['id']));
    expect(compare(before, { ...before, propertyNames: { enum: ['unused', 'id', 'id'] } })).toEqual(
      complete(),
    );
  });

  it('compares unrestricted baselines and does not echo enum-only strings', () => {
    const before = object({ field: leaf }, ['field']);
    const after = {
      ...before,
      propertyNames: { enum: ['unrelated value'] },
      additionalProperties: false,
    };
    for (const baseline of [
      before,
      { ...before, propertyNames: {} },
      { ...before, propertyNames: { type: 'string' } },
    ]) {
      expect(compare(baseline, after)).toEqual(complete(['field']));
      expect(compare(after, baseline)).toEqual(complete());
    }
  });

  it('promotes a retained contradiction only when the entire nested path becomes required', () => {
    const inner = object({ count: { type: 'integer' } }, ['count'], ['size']);
    const fields = { payload: object({ stats: inner }, ['stats']) };
    const before = object(fields);
    const after = object(fields, ['payload']);
    expect(compare(before, after)).toEqual(complete(['payload', 'stats', 'count']));
    expect(compare(after, after)).toEqual(complete());
    expect(compare(before, before)).toEqual(inconclusive);
  });

  it('keeps unreachable optional object branches inconclusive without partial findings', () => {
    const child = object({ name: leaf }, ['name']);
    const before = object({ child, a: leaf }, ['a']);
    expect(compare(before, { ...before, propertyNames: { enum: ['other'] } })).toEqual(
      inconclusive,
    );
    const conflicting = { ...child, propertyNames: { enum: ['other'] } };
    expect(compare(before, object({ child: conflicting, a: leaf }, ['a'], ['child']))).toEqual(
      inconclusive,
    );
  });

  it('uses literal path segments in stable code unit order regardless of input order', () => {
    const child = object({ 'b/~': leaf }, ['b/~']);
    const before = object({ 'a.b/~': leaf, a: child, ['__proto__']: leaf });
    const fields = {
      ['__proto__']: leaf,
      a: { ...child, propertyNames: { enum: ['B/~'] } },
      'a.b/~': leaf,
    };
    const after = object(fields, ['a.b/~', 'a', '__proto__'], ['a', 'a.b', 'proto']);
    const expected = complete(['__proto__'], ['a', 'b/~'], ['a.b/~']);
    expect(compare(before, after)).toEqual(expected);
    expect(
      compare(
        before,
        object(
          { ...before.properties, a: fields.a },
          ['__proto__', 'a', 'a.b/~'],
          ['proto', 'a.b', 'a'],
        ),
      ),
    ).toEqual(expected);
  });

  it('compares only matched objects and rejects retained object/leaf shape changes', () => {
    const nested = object({ name: leaf }, ['name'], ['other']);
    const before = object({ removed: nested }, ['removed']);
    expect(compare(before, object({ added: nested }, ['added']))).toEqual(complete());
    expect(compare(before, object({ removed: leaf }))).toEqual(inconclusive);
  });

  it('rejects unsupported or malformed input on either side without partial results', () => {
    const before = object({ id: leaf }, ['id']);
    const after = object({ id: leaf }, ['id'], ['other']);
    for (const change of [
      { propertyNames: { pattern: '^id$' } },
      { propertyNames: { $ref: '#/$defs/key' } },
      { propertyNames: { enum: ['other'], minLength: 1 } },
      { propertyNames: { enum: [] } },
      { propertyNames: { enum: ['other', 1] } },
      { propertyNames: { type: 'number', enum: ['other'] } },
      { properties: { id: leaf, extra: { $ref: '#/$defs/value' } } },
      { required: ['ID'] },
      { required: ['id', 'id'] },
      { required: 'id' },
      { minProperties: -1 },
      { anyOf: [] },
    ]) {
      expect(compare(before, { ...after, ...change })).toEqual(inconclusive);
      expect(compare({ ...before, ...change }, after)).toEqual(inconclusive);
    }
  });

  it('bounds decoded graphs and rejects non-JSON input without reading getters', () => {
    const before = object({ id: leaf }, ['id']);
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    let accessed = false;
    const accessor = Object.defineProperty({}, 'id', {
      enumerable: true,
      get() {
        accessed = true;
        return leaf;
      },
    });
    let deep: unknown = leaf;
    for (let i = 0; i < 7; i++) deep = object({ nested: deep });
    const wide = object({}, [], Array<string>(1000).fill('x'));
    const large = object(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [i, wide])));
    for (const invalid of [
      object(cycle),
      object(accessor),
      deep,
      large,
      object({}, [], Array<string>(1001).fill('x')),
      object({}, [], ['x'.repeat(513)]),
      object({}, [], new Array<string>(2)),
      { ...before, required: undefined },
    ]) {
      expect(compare(before, invalid)).toEqual(inconclusive);
    }
    expect(accessed).toBe(false);
  });
});
