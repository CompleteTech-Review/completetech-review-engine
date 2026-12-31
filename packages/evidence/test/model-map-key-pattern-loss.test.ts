import { describe, expect, it } from 'vitest';
import { compareModelMapKeyPatternLoss } from '../src/model-map-key-pattern-loss.js';

const compare = (before: unknown, after: unknown) =>
  compareModelMapKeyPatternLoss({ before, after });
const dictionary = (pattern: string, extra: Record<string, unknown> = {}) => ({
  type: 'object',
  propertyNames: { pattern },
  additionalProperties: true,
  ...extra,
});

describe('model map key pattern loss', () => {
  it('reports a removed anchored prefix with a concrete newly allowed key', () => {
    const result = compare(dictionary('^acct-'), { type: 'object', additionalProperties: true });
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'removed-property-name-pattern',
          propertyPath: '$',
          beforePattern: '^acct-',
          newlyAllowedKey: 'x',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('compares retained nested dictionaries by typed property path', () => {
    const before = {
      type: 'object',
      properties: { 'labels.v1': dictionary('^team-') },
    };
    const after = {
      type: 'object',
      properties: { 'labels.v1': { type: 'object', additionalProperties: true } },
    };
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'removed-property-name-pattern',
        propertyPath: '$.properties["labels.v1"]',
        beforePattern: '^team-',
        newlyAllowedKey: 'x',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores unchanged, moved, and arbitrary regular expressions', () => {
    expect(compare(dictionary('^acct-'), dictionary('^acct-')).diagnostics).toEqual([]);
    expect(
      compare(dictionary('^acct-'), {
        type: 'object',
        patternProperties: { '^acct-': { type: 'string' } },
        additionalProperties: true,
      }).diagnostics,
    ).toEqual([]);
    expect(compare(dictionary('^(acct|user)-'), { type: 'object' }).diagnostics).toEqual([]);
  });

  it('handles literal punctuation without compiling caller patterns', () => {
    expect(compare(dictionary('^team\\.v1-'), { type: 'object' }).diagnostics).toEqual([
      {
        code: 'removed-property-name-pattern',
        propertyPath: '$',
        beforePattern: '^team\\.v1-',
        newlyAllowedKey: 'x',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps competing key restrictions, closed maps, and empty-only maps conservative', () => {
    expect(
      compare(dictionary('^acct-', { minLength: 8 }), {
        type: 'object',
        propertyNames: { minLength: 8 },
      }).diagnostics,
    ).toEqual([]);
    expect(
      compare(dictionary('^acct-'), { type: 'object', additionalProperties: false }).diagnostics,
    ).toEqual([]);
    expect(
      compare(dictionary('^acct-', { maxProperties: 0 }), {
        type: 'object',
        maxProperties: 0,
      }).diagnostics,
    ).toEqual([]);
  });

  it('is deterministic, bounded, and inconclusive for malformed or incomplete input', () => {
    const before = { type: 'object', properties: { z: dictionary('^z-'), a: dictionary('^a-') } };
    const after = {
      type: 'object',
      properties: { a: { type: 'object' }, z: { type: 'object' } },
    };
    const first = compare(before, after);
    expect(compare(structuredClone(before), structuredClone(after))).toEqual(first);
    expect(first.diagnostics.map((d) => 'propertyPath' in d && d.propertyPath)).toEqual([
      '$.properties["a"]',
      '$.properties["z"]',
    ]);
    expect(compare({ type: 'object', properties: [] }, after).status).toBe('inconclusive');
    expect(
      compare(before, { type: 'object', properties: { a: { $ref: '#/$defs/x' } } }).status,
    ).toBe('inconclusive');
    expect(compare({ type: 'object' }, { type: 'object', properties: { a: {} } }).status).toBe(
      'complete',
    );
  });
});
