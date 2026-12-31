import { describe, expect, it } from 'vitest';
import { compareModelOutputStringDomain } from '../src/model-output-string-domain.js';

const schema = (properties: Record<string, unknown>) => ({ type: 'object', properties });
const string = (options: Record<string, unknown> = {}) => ({ type: 'string', ...options });
const result = (diagnostics: readonly unknown[]) => ({
  validatorVersion: '1.0.0',
  status: 'complete',
  evidenceLevel: 'model_inferred',
  diagnostics,
});

describe('ModelGuard impossible string output domains', () => {
  it('uses Unicode code point counts and reports no enum contents', () => {
    expect(
      compareModelOutputStringDomain(
        schema({ label: string({ enum: ['🛰'] }) }),
        schema({ label: string({ minLength: 1, maxLength: 1, enum: ['🛰'] }) }),
      ),
    ).toEqual(result([]));
    const report = compareModelOutputStringDomain(
      schema({ label: string({ enum: ['🛰'] }) }),
      schema({ label: string({ minLength: 2, maxLength: 2, enum: ['🛰'] }) }),
    );
    expect(report).toEqual(
      result([
        {
          code: 'empty-retained-string-domain',
          property: 'label',
          beforeFeasibleCount: 1,
          afterFeasibleCount: 0,
          afterEnumCount: 1,
          evidenceLevel: 'model_inferred',
        },
      ]),
    );
    expect(JSON.stringify(report)).not.toContain('🛰');
  });

  it('treats the empty string as a feasible zero-length member', () => {
    expect(
      compareModelOutputStringDomain(
        schema({ value: string({ enum: [''] }) }),
        schema({ value: string({ minLength: 1, enum: [''] }) }),
      ),
    ).toEqual(
      result([
        {
          code: 'empty-retained-string-domain',
          property: 'value',
          beforeFeasibleCount: 1,
          afterFeasibleCount: 0,
          afterEnumCount: 1,
          evidenceLevel: 'model_inferred',
        },
      ]),
    );
  });

  it('reports the joint effect when tightening and enum replacement are harmless alone', () => {
    const before = schema({ value: string({ minLength: 1, maxLength: 4, enum: ['cat', 'owl'] }) });
    const tightened = schema({
      value: string({ minLength: 3, maxLength: 3, enum: ['cat', 'owl'] }),
    });
    const replaced = schema({
      value: string({ minLength: 1, maxLength: 4, enum: ['sun', 'mars'] }),
    });
    const combined = schema({
      value: string({ minLength: 5, maxLength: 5, enum: ['sun', 'mars'] }),
    });
    expect(compareModelOutputStringDomain(before, tightened)).toEqual(result([]));
    expect(compareModelOutputStringDomain(before, replaced)).toEqual(result([]));
    expect(compareModelOutputStringDomain(before, combined)).toEqual(
      result([
        {
          code: 'empty-retained-string-domain',
          property: 'value',
          beforeFeasibleCount: 2,
          afterFeasibleCount: 0,
          afterEnumCount: 2,
          evidenceLevel: 'model_inferred',
        },
      ]),
    );
  });

  it('does not report a surviving member or a domain that was already empty', () => {
    expect(
      compareModelOutputStringDomain(
        schema({
          survives: string({ enum: ['a', 'long'] }),
          empty: string({ minLength: 5, enum: ['x'] }),
        }),
        schema({
          survives: string({ minLength: 2, enum: ['a', 'long'] }),
          empty: string({ minLength: 6, enum: ['x'] }),
        }),
      ),
    ).toEqual(result([]));
  });

  it('orders diagnostics by property regardless of declaration or enum order', () => {
    const before = schema({ z: string({ enum: ['a'] }), a: string({ enum: ['b'] }) });
    const after = schema({
      a: string({ minLength: 2, enum: ['b'] }),
      z: string({ minLength: 2, enum: ['a'] }),
    });
    const compared = compareModelOutputStringDomain(before, after);
    expect(
      compared.diagnostics.map((diagnostic) => 'property' in diagnostic && diagnostic.property),
    ).toEqual(['a', 'z']);
    expect(compareModelOutputStringDomain(structuredClone(before), structuredClone(after))).toEqual(
      compared,
    );
  });

  it('returns inconclusive for malformed, incomplete, and unsupported schema input', () => {
    const before = schema({ value: string({ enum: ['ok'] }) });
    const invalid = [
      schema({ value: string({ enum: [] }) }),
      schema({ value: string({ enum: ['ok', 1] }) }),
      schema({ value: string({ enum: ['ok', 'ok'] }) }),
      schema({ value: string({ minLength: 2, maxLength: 1, enum: ['ok'] }) }),
      schema({ value: string({ pattern: '^ok$', enum: ['ok'] }) }),
      { type: 'object' },
      { ...before, anyOf: [before] },
    ];
    for (const after of invalid) {
      expect(compareModelOutputStringDomain(before, after)).toEqual({
        validatorVersion: '1.0.0',
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
    }
  });

  it('rejects oversized and non-JSON decoded input', () => {
    const valid = schema({ value: string({ enum: ['x'] }) });
    expect(() =>
      compareModelOutputStringDomain(
        valid,
        schema(
          Object.fromEntries(
            Array.from({ length: 1001 }, (_, i) => [`p${i}`, string({ enum: ['x'] })]),
          ),
        ),
      ),
    ).toThrow('invalid or oversized input');
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    expect(() => compareModelOutputStringDomain(cycle, valid)).toThrow(
      'invalid or oversized input',
    );
  });
});
