import { describe, expect, it } from 'vitest';
import { compareModelOutputNullability } from '../src/model-output-nullability.js';

const schema = (properties: Record<string, unknown>, required?: string[]) => ({
  type: 'object',
  properties,
  ...(required ? { required } : {}),
});
const field = (type: unknown) => ({ type });

describe('ModelGuard output nullability', () => {
  it('reports changes in both directions at model_inferred level', () => {
    expect(
      compareModelOutputNullability(
        schema({ strict: field('string'), flexible: field(['integer', 'null']) }),
        schema({ strict: field(['null', 'string']), flexible: field('integer') }),
      ),
    ).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        { code: 'became-non-nullable', property: 'flexible', evidenceLevel: 'model_inferred' },
        { code: 'became-nullable', property: 'strict', evidenceLevel: 'model_inferred' },
      ],
    });
  });

  it('normalizes union ordering and ignores omitted properties and required-list changes', () => {
    expect(
      compareModelOutputNullability(
        schema({ value: field(['string', 'null']), removed: field('string') }, ['value']),
        schema({ value: field(['null', 'string']), added: field(['number', 'null']) }, []),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('keeps an absent property distinct from an explicit null type', () => {
    expect(
      compareModelOutputNullability(schema({}), schema({ value: field('null') })),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
    expect(
      compareModelOutputNullability(
        schema({ value: field('string') }),
        schema({ value: field('null') }),
      ),
    ).toMatchObject({
      status: 'complete',
      diagnostics: [
        { code: 'became-nullable', property: 'value', evidenceLevel: 'model_inferred' },
      ],
    });
  });

  it('returns inconclusive without partial results for malformed or unsupported schemas', () => {
    const valid = schema({ a: field('string'), b: field(['string', 'null']) });
    const invalid = [
      schema({ a: field(['string', 'string']) }),
      schema({ a: field(['null', 'null']) }),
      schema({ a: field(['string', 'null', 'number']) }),
      schema({ a: { anyOf: [field('string'), field('null')] } }),
      schema({ a: { oneOf: [field('string'), field('null')] } }),
      schema({ a: { type: 'string', pattern: 'x' } }),
      { ...valid, allOf: [valid] },
    ];
    for (const after of invalid) {
      expect(compareModelOutputNullability(valid, after)).toEqual({
        validatorVersion: '1.0.0',
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
    }
  });

  it('enforces the decoded-input bounds', () => {
    expect(() =>
      compareModelOutputNullability(
        schema({ value: field('string') }),
        schema(
          Object.fromEntries(
            Array.from({ length: 1001 }, (_, index) => [`p${index}`, field('string')]),
          ),
        ),
      ),
    ).toThrow('invalid or oversized input');
  });
});
