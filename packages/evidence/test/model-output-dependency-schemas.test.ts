import { describe, expect, it } from 'vitest';
import { compareModelOutputDependencySchemas } from '../src/model-output-dependency-schemas.js';

const schema = (
  properties: readonly string[],
  dependentSchemas: Record<string, unknown>,
  required?: readonly string[],
) => ({
  type: 'object',
  properties: Object.fromEntries(properties.map((name) => [name, { type: 'string' }])),
  ...(required === undefined ? {} : { required }),
  dependentSchemas,
});
const dependency = (required: readonly string[]) => ({ required });

describe('ModelGuard dependentSchemas output constraints', () => {
  it('reports removed trigger constraints separately from smaller lists', () => {
    const before = schema(['alpha', 'beta', 'x', 'y'], {
      alpha: dependency(['x', 'y']),
      beta: dependency(['x']),
    });
    const after = schema(['alpha', 'beta', 'x', 'y'], { alpha: dependency(['x']) });

    expect(compareModelOutputDependencySchemas(before, after).diagnostics).toEqual([
      {
        code: 'removed-dependent-requirement',
        trigger: 'alpha',
        dependent: 'y',
        evidenceLevel: 'model_inferred',
      },
      { code: 'removed-trigger-constraint', trigger: 'beta', evidenceLevel: 'model_inferred' },
    ]);
  });

  it('reports conditional requirements that become unconditional', () => {
    const before = schema(['alpha', 'x', 'y'], { alpha: dependency(['x', 'y']) });
    const after = schema(['alpha', 'x', 'y'], { alpha: dependency(['y']) }, ['x']);

    expect(compareModelOutputDependencySchemas(before, after).diagnostics).toEqual([
      {
        code: 'became-unconditional',
        trigger: 'alpha',
        dependent: 'x',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('handles simultaneous trigger changes, empty lists, duplicates, and ordering', () => {
    const before = schema(['alpha', 'beta', 'x', 'y'], {
      alpha: dependency(['x', 'y']),
      beta: dependency(['y']),
    });
    const after = schema(['alpha', 'beta', 'x', 'y'], {
      alpha: dependency(['y', 'x']),
      beta: dependency([]),
    });
    expect(compareModelOutputDependencySchemas(before, after).diagnostics).toEqual([
      {
        code: 'removed-dependent-requirement',
        trigger: 'beta',
        dependent: 'y',
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(
      compareModelOutputDependencySchemas(
        schema(['alpha', 'x'], { alpha: dependency(['x', 'x']) }),
        schema(['alpha', 'x'], { alpha: dependency(['x']) }),
      ).status,
    ).toBe('inconclusive');
  });

  it('returns complete with no diagnostics for unchanged empty constraints', () => {
    const value = schema(['alpha'], { alpha: dependency([]) });
    expect(compareModelOutputDependencySchemas(value, value)).toMatchObject({
      status: 'complete',
      diagnostics: [],
      evidenceLevel: 'model_inferred',
    });
  });

  it('leaves dependentRequired and ordinary required comparisons outside this check', () => {
    expect(
      compareModelOutputDependencySchemas(
        { type: 'object', properties: {}, required: ['x'] },
        { type: 'object', properties: {}, required: [] },
      ).status,
    ).toBe('inconclusive');
    expect(
      compareModelOutputDependencySchemas(schema(['alpha'], { alpha: dependency([]) }), {
        ...schema(['alpha'], {}),
        dependentRequired: { alpha: ['x'] },
      }).status,
    ).toBe('inconclusive');
  });

  it('returns inconclusive for references, compositions, and unsupported dependency schemas', () => {
    const valid = schema(['alpha', 'x'], { alpha: dependency(['x']) });
    const invalid = [
      { $ref: '#/$defs/Output' },
      { ...valid, dependentSchemas: { alpha: { allOf: [dependency(['x'])] } } },
      { ...valid, dependentSchemas: { alpha: { required: ['x'], type: 'object' } } },
      { ...valid, dependentSchemas: { missing: dependency(['x']) } },
      { ...valid, dependentSchemas: { alpha: dependency(['missing']) } },
      { ...valid, dependentSchemas: { alpha: dependency(['x', 'x']) } },
      { ...valid, dependentSchemas: { alpha: { required: 'x' } } },
    ];
    for (const candidate of invalid) {
      expect(compareModelOutputDependencySchemas(valid, candidate).status).toBe('inconclusive');
      expect(compareModelOutputDependencySchemas(candidate, valid).status).toBe('inconclusive');
    }
  });

  it('returns inconclusive for input exceeding traversal limits or containing cycles', () => {
    const valid = schema(['alpha'], { alpha: dependency([]) });
    const cyclic: Record<string, unknown> = { type: 'object' };
    cyclic.properties = { alpha: cyclic };
    expect(compareModelOutputDependencySchemas(valid, cyclic).status).toBe('inconclusive');
    expect(
      compareModelOutputDependencySchemas(
        valid,
        schema(['alpha'], { alpha: dependency(['x'.repeat(513)]) }),
      ).status,
    ).toBe('inconclusive');
  });
});
