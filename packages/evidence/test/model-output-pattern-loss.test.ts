import { describe, expect, it } from 'vitest';
import { compareModelOutputPatternLoss } from '../src/model-output-pattern-loss.js';

const schema = (properties: Record<string, unknown>) => ({ type: 'object', properties });
const string = (pattern?: unknown) => ({
  type: 'string',
  ...(pattern === undefined ? {} : { pattern }),
});

describe('ModelGuard output pattern loss', () => {
  it('reports a previously constrained field when its pattern disappears', () => {
    expect(
      compareModelOutputPatternLoss(
        schema({ value: string('^[A-Z]+$') }),
        schema({ value: string() }),
      ),
    ).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'pattern-removed',
          property: 'value',
          beforePattern: '^[A-Z]+$',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('reports changed patterns as unknown and keeps property order stable', () => {
    const result = compareModelOutputPatternLoss(
      schema({ z: string('^z+$'), a: string('^a+$') }),
      schema({ a: string('^[a-z]+$'), z: string('^z{1,4}$') }),
    );
    expect(result.diagnostics.map((item) => 'property' in item && item.property)).toEqual([
      'a',
      'z',
    ]);
    expect(result.diagnostics).toEqual([
      {
        code: 'pattern-changed-strength-unknown',
        property: 'a',
        beforePattern: '^a+$',
        afterPattern: '^[a-z]+$',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'pattern-changed-strength-unknown',
        property: 'z',
        beforePattern: '^z+$',
        afterPattern: '^z{1,4}$',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores unchanged patterns, empty patterns, new restrictions and unmatched properties', () => {
    expect(
      compareModelOutputPatternLoss(
        schema({
          unchanged: string('^x$'),
          empty: string(''),
          removed: string('^y$'),
          old: string(),
        }),
        schema({
          unchanged: string('^x$'),
          empty: string(),
          removed: string(''),
          added: string('^z$'),
        }),
      ),
    ).toMatchObject({
      status: 'complete',
      diagnostics: [{ code: 'pattern-removed', property: 'removed', beforePattern: '^y$' }],
    });
  });

  it('does not evaluate regex syntax', () => {
    expect(
      compareModelOutputPatternLoss(schema({ value: string('[') }), schema({ value: string() }))
        .diagnostics,
    ).toMatchObject([{ code: 'pattern-removed', beforePattern: '[' }]);
  });

  it('returns inconclusive for malformed constraints and unsupported schemas', () => {
    const before = schema({ value: string('^x$') });
    for (const after of [
      schema({ value: { type: 'string', pattern: 3 } }),
      schema({ value: { type: 'string', pattern: null } }),
      schema({ value: { $ref: '#/$defs/Value' } }),
      { ...before, $defs: { Value: string() } },
    ]) {
      expect(compareModelOutputPatternLoss(before, after)).toEqual({
        validatorVersion: '1.0.0',
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
    }
  });

  it('enforces shared decoded input limits', () => {
    expect(() =>
      compareModelOutputPatternLoss(
        schema({ value: string() }),
        schema({ value: string('x'.repeat(513)) }),
      ),
    ).toThrow('invalid or oversized input');
    expect(() =>
      compareModelOutputPatternLoss(
        schema({ value: string() }),
        schema(Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`p${i}`, string()]))),
      ),
    ).toThrow('invalid or oversized input');
  });
});
