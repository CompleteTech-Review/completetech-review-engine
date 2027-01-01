import { describe, expect, it } from 'vitest';
import { compareModelArrayObjectFields } from '../src/model-array-object-fields.js';

const schema = (properties: Record<string, unknown>) => ({ type: 'object', properties });
const object = (properties: Record<string, unknown>, required: readonly string[] = []) => ({
  type: 'object',
  properties,
  required,
});
const array = (items: unknown) => ({ type: 'array', items });
const leaf = (type: string) => ({ type });

describe('ModelGuard array object fields', () => {
  it('reports removed required item fields with the array and item boundary in the path', () => {
    const result = compareModelArrayObjectFields(
      schema({ records: array(object({ id: leaf('string') }, ['id'])) }),
      schema({ records: array(object({})) }),
    );
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'removed-required-property',
        path: ['records', 'items', 'id'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports optionalization and nested primitive changes without flattening punctuated names', () => {
    const result = compareModelArrayObjectFields(
      schema({
        'records.v1': array(
          object({ details: object({ 'status.code': leaf('string') }, ['status.code']) }, [
            'details',
          ]),
        ),
      }),
      schema({
        'records.v1': array(
          object({ details: object({ 'status.code': leaf('integer') }, []) }, []),
        ),
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'required-became-optional',
        path: ['records.v1', 'items', 'details'],
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'required-became-optional',
        path: ['records.v1', 'items', 'details', 'status.code'],
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'changed-primitive-type',
        path: ['records.v1', 'items', 'details', 'status.code'],
        beforeType: 'string',
        afterType: 'integer',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('leaves unchanged arrays empty and keeps deterministic array identity ordering', () => {
    const unchanged = schema({ records: array(object({ id: leaf('string') }, ['id'])) });
    expect(compareModelArrayObjectFields(unchanged, structuredClone(unchanged))).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
    const changed = compareModelArrayObjectFields(
      schema({ z: array(object({ key: leaf('string') }, ['key'])), a: array(object({})) }),
      schema({ z: array(object({})), a: array(object({})) }),
    );
    expect(changed.diagnostics.flatMap((item) => ('path' in item ? [item.path[0]] : []))).toEqual([
      'z',
    ]);
  });

  it('returns inconclusive for mixed item kinds and unresolved references', () => {
    const valid = schema({ records: array(object({ id: leaf('string') }, ['id'])) });
    const unsupported = [
      schema({ records: array(leaf('string')) }),
      schema({ records: array({ $ref: '#/$defs/Record' }) }),
      schema({ records: array({ oneOf: [object({ id: leaf('string') })] }) }),
      schema({ records: array([object({ id: leaf('string') })]) }),
    ];
    for (const candidate of unsupported) {
      expect(compareModelArrayObjectFields(valid, candidate).status).toBe('inconclusive');
      expect(compareModelArrayObjectFields(candidate, valid).status).toBe('inconclusive');
    }
    expect(
      compareModelArrayObjectFields(
        schema({ records: array(object({})) }),
        schema({ records: array(leaf('string')) }),
      ).status,
    ).toBe('inconclusive');
  });

  it('returns inconclusive when the aggregate traversal budget is exceeded', () => {
    const properties = Object.fromEntries(
      Array.from({ length: 1_000 }, (_, index) => [
        `record${index}`,
        array(
          object(
            Object.fromEntries(
              Array.from({ length: 8 }, (_, field) => [`field${field}`, leaf('string')]),
            ),
          ),
        ),
      ]),
    );
    const before = schema(properties);
    expect(compareModelArrayObjectFields(before, structuredClone(before)).status).toBe(
      'inconclusive',
    );
  });
});
