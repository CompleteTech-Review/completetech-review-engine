import { describe, expect, it } from 'vitest';
import {
  MODEL_ARRAY_OBJECT_CLOSURE_VERSION,
  compareModelArrayObjectClosure,
} from '../src/model-array-object-closure.js';

const object = (properties: Record<string, unknown>, additionalProperties?: unknown) => ({
  type: 'object',
  properties,
  ...(additionalProperties === undefined ? {} : { additionalProperties }),
});
const array = (items: unknown) => ({ type: 'array', items });
const leaf = (type = 'string') => ({ type });
const root = (properties: Record<string, unknown>) => object(properties);

describe('ModelGuard array object closure delta', () => {
  it('reports newly open dictionaries and newly declared keys in stable order', () => {
    const before = root({
      records: array(object({ id: leaf() }, false)),
      zeta: array(object({ id: leaf() }, false)),
    });
    const after = root({
      zeta: array(object({ id: leaf(), later: leaf(), extra: leaf() }, false)),
      records: array(object({ id: leaf() })),
    });

    expect(compareModelArrayObjectClosure(before, after)).toEqual({
      validatorVersion: MODEL_ARRAY_OBJECT_CLOSURE_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'ceased-rejecting-extra-keys',
          path: ['records'],
          keys: [],
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'added-declared-keys',
          path: ['zeta'],
          keys: ['extra', 'later'],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('treats omitted additionalProperties and false retained on both sides correctly', () => {
    const before = root({
      open: array(object({ id: leaf() })),
      closed: array(object({ id: leaf() }, false)),
    });
    const after = root({
      open: array(object({ id: leaf() }, true)),
      closed: array(object({ id: leaf() }, false)),
    });
    expect(compareModelArrayObjectClosure(before, after).diagnostics).toEqual([]);
  });

  it('reports removed optional keys from retained closed item objects', () => {
    const before = root({ entries: array(object({ id: leaf(), old: leaf() }, false)) });
    const after = root({ entries: array(object({ id: leaf() }, false)) });
    expect(compareModelArrayObjectClosure(before, after).diagnostics).toEqual([
      {
        code: 'removed-declared-keys',
        path: ['entries'],
        keys: ['old'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports nested array item paths', () => {
    const before = root({
      groups: array(object({ members: array(object({ id: leaf() }, false)) }, false)),
    });
    const after = root({
      groups: array(object({ members: array(object({ id: leaf() })) }, false)),
    });
    expect(compareModelArrayObjectClosure(before, after).diagnostics).toEqual([
      {
        code: 'ceased-rejecting-extra-keys',
        path: ['groups', 'members'],
        keys: [],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('returns inconclusive for schema-valued tails and unsupported patterns or references', () => {
    for (const item of [
      { ...object({ id: leaf() }), additionalProperties: leaf() },
      { ...object({ id: leaf() }), patternProperties: { '^x': leaf() } },
      { ...object({ id: leaf() }), $ref: '#/$defs/item' },
    ]) {
      expect(
        compareModelArrayObjectClosure(root({ rows: array(item) }), root({ rows: array(item) })),
      ).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('leaves tuple arrays and top-level objects outside this comparison', () => {
    const before = root({ tuple: { type: 'array', items: [object({ a: leaf() }, false)] } });
    const after = root({ tuple: { type: 'array', items: [object({ b: leaf() })] } });
    expect(compareModelArrayObjectClosure(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
    expect(
      compareModelArrayObjectClosure(object({ a: leaf() }, false), object({ b: leaf() })),
    ).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
  });
});
