import { describe, expect, it } from 'vitest';
import { compareModelOutputStringArrayPatterns } from '../src/model-output-string-array-pattern.js';

const schema = (properties: Record<string, unknown>) => ({ type: 'object', properties });
const array = (pattern?: string, limits: Record<string, unknown> = {}) => ({
  type: 'array',
  items: pattern === undefined ? { type: 'string' } : { type: 'string', pattern },
  ...limits,
});

describe('ModelGuard string array item pattern delta', () => {
  it('separately reports removed, added, and replaced patterns without exposing contents', () => {
    const result = compareModelOutputStringArrayPatterns(
      schema({ removed: array('^old$'), added: array(), replaced: array('[a-z]+') }),
      schema({ removed: array(), added: array('^new$'), replaced: array('[A-Z]+') }),
    );
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        { code: 'added-pattern', path: ['added'], evidenceLevel: 'model_inferred' },
        { code: 'removed-pattern', path: ['removed'], evidenceLevel: 'model_inferred' },
        { code: 'replaced-pattern', path: ['replaced'], evidenceLevel: 'model_inferred' },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('old');
    expect(JSON.stringify(result)).not.toContain('new');
  });

  it('compares retained arrays when outer constraints stay stable and traverses nested objects', () => {
    const before = schema({
      outer: {
        type: 'object',
        properties: { 'literal.key': array('^a$', { minItems: 1, maxItems: 4 }) },
      },
    });
    const after = schema({
      outer: {
        type: 'object',
        properties: { 'literal.key': array('^b$', { minItems: 1, maxItems: 4 }) },
      },
    });
    expect(compareModelOutputStringArrayPatterns(before, after).diagnostics).toEqual([
      { code: 'replaced-pattern', path: ['outer', 'literal.key'], evidenceLevel: 'model_inferred' },
    ]);
  });

  it('ignores array, object, and required-property order and sorts paths deterministically', () => {
    const before = schema({
      z: array('z'),
      a: { type: 'object', properties: { b: array('b'), a: array('a') }, required: ['a', 'b'] },
    });
    const after = schema({
      a: { required: ['b', 'a'], properties: { a: array('A'), b: array('B') }, type: 'object' },
      z: array('Z'),
    });
    const result = compareModelOutputStringArrayPatterns(before, after);
    expect(
      compareModelOutputStringArrayPatterns(structuredClone(before), structuredClone(after)),
    ).toEqual(result);
    expect(result.diagnostics.map((item) => ('path' in item ? item.path : []))).toEqual([
      ['a', 'a'],
      ['a', 'b'],
      ['z'],
    ]);
  });

  it('does not emit changes for unchanged or non-retained arrays', () => {
    expect(
      compareModelOutputStringArrayPatterns(
        schema({ same: array('x'), removed: array('gone') }),
        schema({ same: array('x'), added: array('new') }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('returns inconclusive for tuples, references, compositions, invalid patterns, and shape changes', () => {
    const valid = schema({ values: array('x') });
    const unsupported = [
      schema({ values: { type: 'array', items: [{ type: 'string' }] } }),
      schema({ values: { type: 'array', items: { $ref: '#/$defs/Value' } } }),
      schema({ values: { type: 'array', items: { type: 'string', anyOf: [] } } }),
      schema({ values: { type: 'array', items: { type: 'string', pattern: 7 } } }),
      { ...valid, allOf: [valid] },
    ];
    for (const candidate of unsupported) {
      expect(compareModelOutputStringArrayPatterns(valid, candidate).status).toBe('inconclusive');
      expect(compareModelOutputStringArrayPatterns(candidate, valid).status).toBe('inconclusive');
    }
  });

  it('rejects invalid identities and bounded-input violations', () => {
    const valid = schema({ values: array('x') });
    expect(
      compareModelOutputStringArrayPatterns(valid, schema({ 'bad/name': array('y') })).status,
    ).toBe('inconclusive');
    const deep: Record<string, unknown> = { type: 'string' };
    let current: Record<string, unknown> = deep;
    for (let i = 0; i < 13; i++) {
      const next: Record<string, unknown> = { type: 'object', properties: { child: current } };
      current = next;
    }
    expect(() => compareModelOutputStringArrayPatterns(current, current)).toThrow(
      'invalid or oversized input',
    );
    expect(() =>
      compareModelOutputStringArrayPatterns(valid, { pattern: 'x'.repeat(513) }),
    ).toThrow('invalid or oversized input');
  });
});
