import { describe, expect, it } from 'vitest';
import {
  MODEL_OUTPUT_CONDITIONAL_FIELDS_VERSION,
  compareModelOutputConditionalFields,
} from '../src/model-output-conditional-fields.js';

const leaf = (type = 'string') => ({ type });
const object = (properties: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  type: 'object',
  properties,
  ...extra,
});
const conditional = (
  properties: Record<string, unknown>,
  discriminator: string,
  value: unknown,
  then: unknown,
  otherwise?: unknown,
) =>
  object(properties, {
    if: { properties: { [discriminator]: { const: value } }, required: [discriminator] },
    then,
    ...(otherwise === undefined ? {} : { else: otherwise }),
  });

describe('ModelGuard conditional output fields', () => {
  it('reports additions and removals in matching true and false branches', () => {
    const properties = { kind: leaf(), alpha: leaf(), beta: leaf(), gamma: leaf() };
    const before = conditional(
      properties,
      'kind',
      'card',
      { required: ['alpha'] },
      {
        required: ['beta'],
      },
    );
    const after = conditional(
      properties,
      'kind',
      'card',
      { required: ['gamma', 'alpha'] },
      {
        required: [],
      },
    );

    expect(compareModelOutputConditionalFields(before, after).diagnostics).toEqual([
      {
        code: 'removed-conditional-required-field',
        path: [],
        discriminator: 'kind',
        branch: 'else',
        field: 'beta',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'added-conditional-required-field',
        path: [],
        discriminator: 'kind',
        branch: 'then',
        field: 'gamma',
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(compareModelOutputConditionalFields(after, before).diagnostics).toEqual([
      {
        code: 'added-conditional-required-field',
        path: [],
        discriminator: 'kind',
        branch: 'else',
        field: 'beta',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'removed-conditional-required-field',
        path: [],
        discriminator: 'kind',
        branch: 'then',
        field: 'gamma',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('treats reordered condition and branch lists as equivalent', () => {
    const properties = { kind: leaf(), a: leaf(), b: leaf() };
    const before = conditional(
      properties,
      'kind',
      1,
      { required: ['a', 'b'] },
      { required: ['b'] },
    );
    const after = object(
      { b: leaf(), a: leaf(), kind: leaf() },
      {
        if: { required: ['kind'], properties: { kind: { const: 1 } } },
        then: { required: ['b', 'a'] },
        else: { required: ['b'] },
      },
    );
    expect(compareModelOutputConditionalFields(before, after).diagnostics).toEqual([]);
  });

  it('compares nested objects at segment paths and keeps typed constants distinct', () => {
    const inner = (value: unknown, required: string[]) =>
      conditional({ kind: leaf(), a: leaf(), b: leaf() }, 'kind', value, { required });
    const before = object({ 'a.b': inner('x', ['a']), a: object({ b: inner(1, ['a']) }) });
    const after = object({ 'a.b': inner('x', ['b']), a: object({ b: inner(1, ['b']) }) });
    expect(compareModelOutputConditionalFields(before, after).diagnostics).toEqual([
      {
        code: 'removed-conditional-required-field',
        path: ['a', 'b'],
        discriminator: 'kind',
        branch: 'then',
        field: 'a',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'added-conditional-required-field',
        path: ['a', 'b'],
        discriminator: 'kind',
        branch: 'then',
        field: 'b',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'removed-conditional-required-field',
        path: ['a.b'],
        discriminator: 'kind',
        branch: 'then',
        field: 'a',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'added-conditional-required-field',
        path: ['a.b'],
        discriminator: 'kind',
        branch: 'then',
        field: 'b',
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(compareModelOutputConditionalFields(inner(1, ['a']), inner('1', ['a'])).status).toBe(
      'inconclusive',
    );
  });

  it('treats omitted branches as empty branch requirements', () => {
    const properties = { kind: leaf(), a: leaf() };
    expect(
      compareModelOutputConditionalFields(
        conditional(properties, 'kind', false, { required: ['a'] }),
        conditional(properties, 'kind', false, { required: ['a'] }, { required: ['a'] }),
      ).diagnostics,
    ).toEqual([
      {
        code: 'added-conditional-required-field',
        path: [],
        discriminator: 'kind',
        branch: 'else',
        field: 'a',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('returns inconclusive when the condition changes', () => {
    expect(
      compareModelOutputConditionalFields(
        conditional({ kind: leaf(), a: leaf() }, 'kind', 'x', { required: ['a'] }),
        conditional({ kind: leaf(), a: leaf() }, 'kind', 'y', { required: ['a'] }),
      ).diagnostics,
    ).toEqual([{ code: 'inconclusive', evidenceLevel: 'model_inferred' }]);
  });

  it.each([
    [
      'ambiguous condition',
      object(
        { kind: leaf(), a: leaf() },
        {
          if: { properties: { kind: { const: 'x' }, a: { const: true } }, required: ['kind'] },
          then: { required: ['a'] },
        },
      ),
    ],
    [
      'malformed branch array',
      conditional({ kind: leaf(), a: leaf() }, 'kind', 'x', { required: ['a', 'a'] }),
    ],
    [
      'unsupported reference',
      { type: 'object', properties: { kind: leaf(), a: leaf() }, $ref: '#/$defs/x' },
    ],
  ])('returns inconclusive for %s', (_label, invalid) => {
    expect(compareModelOutputConditionalFields(invalid, invalid).diagnostics).toEqual([
      { code: 'inconclusive', evidenceLevel: 'model_inferred' },
    ]);
  });

  it('rejects incomplete inputs and depth beyond the supported bound', () => {
    expect(compareModelOutputConditionalFields(undefined, object({})).status).toBe('inconclusive');
    let deep: unknown = conditional({ kind: leaf(), a: leaf() }, 'kind', 'x', { required: ['a'] });
    for (let index = 0; index < 13; index++) deep = object({ child: deep });
    expect(compareModelOutputConditionalFields(deep, deep).status).toBe('inconclusive');
  });

  it('returns a stable complete empty result', () => {
    const schema = conditional({ kind: leaf(), a: leaf() }, 'kind', null, { required: ['a'] });
    expect(compareModelOutputConditionalFields(schema, schema)).toEqual({
      validatorVersion: MODEL_OUTPUT_CONDITIONAL_FIELDS_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });
});
