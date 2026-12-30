import { describe, expect, it } from 'vitest';
import { compareModelNestedOutputSchemas } from '../src/model-nested-output-schema.js';

const object = (properties: Record<string, unknown>, required?: readonly string[]) =>
  required === undefined
    ? { type: 'object', properties }
    : { type: 'object', properties, required };
const leaf = (type: string) => ({ type });

describe('ModelGuard nested output schema delta', () => {
  it('reports required descendant losses, optional children, and primitive type changes', () => {
    const before = object(
      {
        account: object({ id: leaf('string'), status: leaf('string'), active: leaf('boolean') }, [
          'id',
          'status',
        ]),
      },
      ['account'],
    );
    const after = object({ account: object({ id: leaf('integer') }, []) }, ['account']);
    expect(compareModelNestedOutputSchemas(before, after).diagnostics).toEqual([
      {
        code: 'required-became-optional',
        path: ['account', 'id'],
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'changed-primitive-type',
        path: ['account', 'id'],
        beforeType: 'string',
        afterType: 'integer',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'removed-required-property',
        path: ['account', 'status'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps same leaf names under distinct parents separate and treats dotted keys as segments', () => {
    const before = object(
      {
        left: object({ value: leaf('string') }, ['value']),
        right: object({ value: leaf('boolean') }, ['value']),
        'left.value': leaf('number'),
      },
      ['left', 'right', 'left.value'],
    );
    const after = object(
      {
        left: object({ value: leaf('integer') }, ['value']),
        right: object({}, []),
        'left.value': leaf('string'),
      },
      ['left', 'right', 'left.value'],
    );
    expect(compareModelNestedOutputSchemas(before, after).diagnostics).toMatchObject([
      { code: 'changed-primitive-type', path: ['left', 'value'] },
      { code: 'changed-primitive-type', path: ['left.value'] },
      { code: 'removed-required-property', path: ['right', 'value'] },
    ]);
  });

  it('reports an optional parent while preserving requiredness of retained descendants', () => {
    const before = object({ parent: object({ child: leaf('string') }, ['child']) }, ['parent']);
    const after = object({ parent: object({ child: leaf('string') }, ['child']) }, []);
    expect(compareModelNestedOutputSchemas(before, after).diagnostics).toEqual([
      { code: 'required-became-optional', path: ['parent'], evidenceLevel: 'model_inferred' },
    ]);
  });

  it('suppresses descendant loss when the whole parent disappears', () => {
    const before = object({ parent: object({ child: leaf('string') }, ['child']) }, ['parent']);
    expect(compareModelNestedOutputSchemas(before, object({}, [])).diagnostics).toEqual([
      { code: 'removed-required-property', path: ['parent'], evidenceLevel: 'model_inferred' },
    ]);
  });

  it('is deterministic when property and required order changes', () => {
    const before = object({ z: object({ b: leaf('string'), a: leaf('boolean') }, ['b', 'a']) });
    const shuffled = object({ z: object({ a: leaf('boolean'), b: leaf('string') }, ['a', 'b']) });
    const after = object({ z: object({ a: leaf('string') }, []) });
    expect(compareModelNestedOutputSchemas(before, after)).toEqual(
      compareModelNestedOutputSchemas(shuffled, after),
    );
  });

  it('returns inconclusive for references, compositions, malformed required lists, and unsupported nesting', () => {
    const valid = object({ child: object({ value: leaf('string') }, ['value']) });
    const invalid: unknown[] = [
      { $ref: '#/$defs/Output' },
      object({ child: { allOf: [object({})] } }),
      object({ child: { type: 'string', enum: ['x'] } }),
      object({ child: object({ value: leaf('string') }, ['missing']) }),
      object({ child: object({ value: leaf('string') }, ['value', 'value']) }),
      object({ child: object({ value: leaf('string') }, 'value' as unknown as string[]) }),
      object({ child: leaf('string') }),
    ];
    let deep: unknown = leaf('string');
    for (let index = 0; index < 15; index++)
      deep = object({ child: deep as Record<string, unknown> });
    invalid.push(deep);
    const cyclic: Record<string, unknown> = { type: 'object' };
    cyclic.properties = { self: cyclic };
    invalid.push(cyclic);
    for (const [index, candidate] of invalid.entries()) {
      expect(compareModelNestedOutputSchemas(valid, candidate).status, `case ${index}`).toBe(
        'inconclusive',
      );
      expect(compareModelNestedOutputSchemas(candidate, valid).status).toBe('inconclusive');
    }
  });
});
