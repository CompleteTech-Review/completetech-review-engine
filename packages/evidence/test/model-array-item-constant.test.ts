import { describe, expect, it } from 'vitest';
import { compareModelArrayItemConstant } from '../src/model-array-item-constant.js';

const schema = (properties: Record<string, unknown>) => ({ type: 'object', properties });
const array = (item: Record<string, unknown>) => ({ type: 'array', items: item });
const item = (type: string, extra: Record<string, unknown> = {}) => ({ type, ...extra });

describe('ModelGuard primitive array item constants', () => {
  it('reports additions, removals, and replacements without exposing values', () => {
    const secret = 'canary-do-not-return-this-text';
    const result = compareModelArrayItemConstant(
      schema({
        added: array(item('string')),
        removed: array(item('boolean', { const: false })),
        replaced: array(item('string', { const: 'old-value' })),
      }),
      schema({
        added: array(item('string', { const: secret })),
        removed: array(item('boolean')),
        replaced: array(item('string', { const: 'new-value' })),
      }),
    );
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        { kind: 'constant-added', path: '/added/$item', evidenceLevel: 'model_inferred' },
        { kind: 'constant-removed', path: '/removed/$item', evidenceLevel: 'model_inferred' },
        { kind: 'constant-replaced', path: '/replaced/$item', evidenceLevel: 'model_inferred' },
      ],
    });
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it('preserves primitive distinctions, including zero, false, null and omission', () => {
    const before = schema({
      zero: array(item('number', { const: 0 })),
      bool: array(item('boolean', { const: false })),
      nullable: array(item('null', { const: null })),
      omitted: array(item('null')),
    });
    const after = schema({
      zero: array(item('number', { const: 0 })),
      bool: array(item('boolean', { const: true })),
      nullable: array(item('null')),
      omitted: array(item('null', { const: null })),
    });
    expect(compareModelArrayItemConstant(before, after).diagnostics).toEqual([
      { kind: 'constant-replaced', path: '/bool/$item', evidenceLevel: 'model_inferred' },
      { kind: 'constant-removed', path: '/nullable/$item', evidenceLevel: 'model_inferred' },
      { kind: 'constant-added', path: '/omitted/$item', evidenceLevel: 'model_inferred' },
    ]);
  });

  it('compares nested arrays, ignores unrelated removals and escapes property paths', () => {
    const before = schema({
      'group/a~b': schema({ values: array(item('integer')) }),
      unrelated: array(item('string', { const: 'keep' })),
    });
    const after = schema({
      'group/a~b': schema({ values: array(item('integer', { const: 0 })) }),
    });
    expect(compareModelArrayItemConstant(before, after).diagnostics).toEqual([
      {
        kind: 'constant-added',
        path: '/group~1a~0b/values/$item',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('sorts diagnostics deterministically', () => {
    const result = compareModelArrayItemConstant(
      schema({ z: array(item('string')), a: array(item('string')) }),
      schema({
        z: array(item('string', { const: 'z' })),
        a: array(item('string', { const: 'a' })),
      }),
    );
    expect(result.diagnostics.map((diagnostic) => 'path' in diagnostic && diagnostic.path)).toEqual(
      ['/a/$item', '/z/$item'],
    );
  });

  it('marks retained primitive type changes inconclusive even alongside array changes', () => {
    for (const [oldType, newType] of [
      ['string', 'number'],
      ['number', 'integer'],
      ['boolean', 'null'],
    ] as const) {
      const before = schema({
        group: schema({ count: item(oldType) }),
        tags: array(item('string')),
      });
      const after = schema({
        group: schema({ count: item(newType) }),
        tags: array(item('string', { const: 'a' })),
      });
      for (const [oldSchema, newSchema] of [
        [before, after],
        [after, before],
      ]) {
        expect(compareModelArrayItemConstant(oldSchema, newSchema)).toEqual({
          validatorVersion: '1.0.0',
          status: 'inconclusive',
          evidenceLevel: 'model_inferred',
          diagnostics: [{ kind: 'inconclusive', evidenceLevel: 'model_inferred' }],
        });
      }
    }
  });

  it('keeps unsupported shapes inconclusive and rejects malformed bounded inputs', () => {
    const valid = schema({ values: array(item('string')) });
    for (const candidate of [
      schema({ values: { type: 'array', items: [item('string')] } }),
      schema({ values: array({ type: 'string', const: 1 }) }),
      schema({ values: array({ type: 'string', const: 'x', anyOf: [] }) }),
      schema({ values: array({ type: 'string', const: 'x', $ref: '#/$defs/X' }) }),
    ])
      expect(compareModelArrayItemConstant(valid, candidate).status).toBe('inconclusive');
    expect(() =>
      compareModelArrayItemConstant(
        valid,
        schema({ values: array(item('number', { const: Number.NaN })) }),
      ),
    ).toThrow('invalid or oversized input');
    expect(() =>
      compareModelArrayItemConstant(
        valid,
        schema({ values: array(item('string', { const: 'x'.repeat(513) })) }),
      ),
    ).toThrow('invalid or oversized input');
  });
});
