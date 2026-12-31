import { describe, expect, it } from 'vitest';
import { compareModelOutputContains } from '../src/model-output-contains.js';

const DRAFT_2020_12 = 'https://json-schema.org/draft/2020-12/schema';
const DRAFT_2019_09 = 'https://json-schema.org/draft/2019-09/schema';
const DRAFT_07 = 'http://json-schema.org/draft-07/schema#';

const schema = (properties: Record<string, unknown>, dialect: string = DRAFT_2020_12) => ({
  $schema: dialect,
  type: 'object',
  properties,
});

const array = (extra: Record<string, unknown> = {}) => ({
  type: 'array',
  items: { type: 'string' },
  ...extra,
});

describe('ModelGuard output contains constraint delta', () => {
  it('reports lost minimum matches and widened maximum matches for an unchanged contains predicate', () => {
    expect(
      compareModelOutputContains(
        schema({
          tags: array({
            contains: { type: 'string', const: 'approved' },
            minContains: 2,
            maxContains: 4,
          }),
        }),
        schema({
          tags: array({
            contains: { type: 'string', const: 'approved' },
            minContains: 1,
            maxContains: 6,
          }),
        }),
      ),
    ).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'decreased-min-contains',
          path: ['tags'],
          beforeLimit: 2,
          afterLimit: 1,
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'increased-max-contains',
          path: ['tags'],
          beforeLimit: 4,
          afterLimit: 6,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('handles default minContains=1 when contains is present and explicit zero', () => {
    expect(
      compareModelOutputContains(
        schema({
          defaultToZero: array({ contains: { type: 'string' } }),
          defaultToOne: array({ contains: { type: 'string' } }),
          zeroToDefault: array({ contains: { type: 'string' }, minContains: 0 }),
          twoToDefault: array({ contains: { type: 'string' }, minContains: 2 }),
        }),
        schema({
          defaultToZero: array({ contains: { type: 'string' }, minContains: 0 }),
          defaultToOne: array({ contains: { type: 'string' }, minContains: 1 }),
          zeroToDefault: array({ contains: { type: 'string' } }),
          twoToDefault: array({ contains: { type: 'string' } }),
        }),
      ),
    ).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'decreased-min-contains',
          path: ['defaultToZero'],
          afterLimit: 0,
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'decreased-min-contains',
          path: ['twoToDefault'],
          beforeLimit: 2,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('reports removed contains when minimum matches or maximum bounds are lost, and ignores no-op removal', () => {
    expect(
      compareModelOutputContains(
        schema({
          defaultMin: array({ contains: { type: 'string' } }),
          explicitBounds: array({
            contains: { type: 'string', const: 'ok' },
            minContains: 2,
            maxContains: 5,
          }),
          zeroOnly: array({ contains: { type: 'string' }, minContains: 0 }),
          zeroWithMax: array({ contains: { type: 'string' }, minContains: 0, maxContains: 3 }),
        }),
        schema({
          defaultMin: array(),
          explicitBounds: array(),
          zeroOnly: array(),
          zeroWithMax: array(),
        }),
      ),
    ).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'removed-contains',
          path: ['defaultMin'],
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'removed-contains',
          path: ['explicitBounds'],
          beforeMin: 2,
          beforeMax: 5,
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'removed-contains',
          path: ['zeroWithMax'],
          beforeMin: 0,
          beforeMax: 3,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('ignores minContains and maxContains metadata when no contains exists under the supported dialect', () => {
    expect(
      compareModelOutputContains(
        schema({ values: array({ minContains: 3, maxContains: 4 }) }, DRAFT_2019_09),
        schema({ values: array({ minContains: 0, maxContains: 9 }) }, DRAFT_2019_09),
      ),
    ).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('does not report tightened constraints or newly added contains', () => {
    expect(
      compareModelOutputContains(
        schema({
          tightened: array({ contains: { type: 'string' }, minContains: 1, maxContains: 5 }),
          added: array(),
          unchanged: array({ contains: { type: 'integer', const: 1 }, minContains: 1 }),
        }),
        schema({
          tightened: array({ contains: { type: 'string' }, minContains: 2, maxContains: 3 }),
          added: array({ contains: { type: 'string' }, minContains: 1 }),
          unchanged: array({ contains: { type: 'integer', const: 1 } }),
        }),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('reports diagnostics across nested object and array paths in deterministic order', () => {
    const before = schema({
      groups: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            roles: array({ contains: { type: 'string', const: 'admin' }, minContains: 1 }),
          },
        },
      },
      meta: {
        type: 'object',
        properties: {
          flags: array({ contains: { type: 'string' }, maxContains: 2 }),
        },
      },
    });
    const after = schema({
      groups: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            roles: array(),
          },
        },
      },
      meta: {
        type: 'object',
        properties: {
          flags: array({ contains: { type: 'string' } }),
        },
      },
    });
    const first = compareModelOutputContains(before, after);
    expect(compareModelOutputContains(structuredClone(before), structuredClone(after))).toEqual(
      first,
    );
    expect(first.diagnostics).toEqual([
      {
        code: 'removed-contains',
        path: ['groups', '[]', 'roles'],
        beforeMin: 1,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'increased-max-contains',
        path: ['meta', 'flags'],
        beforeLimit: 2,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('returns inconclusive when contains predicate changes on a matched path', () => {
    const before = schema({ tags: array({ contains: { type: 'string', const: 'a' } }) });
    const changedConst = schema({ tags: array({ contains: { type: 'string', const: 'b' } }) });
    const changedType = schema({ tags: array({ contains: { type: 'integer' } }) });
    expect(compareModelOutputContains(before, changedConst).status).toBe('inconclusive');
    expect(compareModelOutputContains(before, changedType).status).toBe('inconclusive');
  });

  it('returns inconclusive for missing, unsupported, or incompatible dialects', () => {
    const v2020 = schema({ tags: array({ contains: { type: 'string' } }) }, DRAFT_2020_12);
    const v2019 = schema({ tags: array({ contains: { type: 'string' } }) }, DRAFT_2019_09);
    const v07 = schema({ tags: array({ contains: { type: 'string' } }) }, DRAFT_07);
    const missing = { type: 'object', properties: { tags: array() } };

    expect(compareModelOutputContains(v2020, v2019).status).toBe('inconclusive');
    expect(compareModelOutputContains(v07, v07).status).toBe('inconclusive');
    expect(compareModelOutputContains(missing, v2020).status).toBe('inconclusive');
  });

  it('returns inconclusive for impossible intervals and invalid limits', () => {
    const valid = schema({ tags: array({ contains: { type: 'string' } }) });
    for (const extra of [
      { contains: { type: 'string' }, minContains: 3, maxContains: 2 },
      { contains: { type: 'string' }, maxContains: 0 },
      { contains: { type: 'string' }, minContains: -1 },
      { contains: { type: 'string' }, maxContains: 1.5 },
      { contains: { type: 'string' }, minContains: '1' },
      { minContains: -1 },
    ]) {
      const invalid = schema({ tags: array(extra) });
      expect(compareModelOutputContains(valid, invalid).status).toBe('inconclusive');
    }
  });

  it('returns inconclusive for unsupported contains predicates, compositions, and shape mismatches', () => {
    const valid = schema({ tags: array({ contains: { type: 'string' } }) });
    const unsupported = [
      schema({ tags: array({ contains: { anyOf: [{ type: 'string' }] } }) }),
      schema({ tags: array({ contains: { $ref: '#/$defs/Tag' } }) }),
      schema({ tags: array({ contains: { type: 'string', pattern: '^a' } }) }),
      schema({ tags: array({ contains: { type: 'integer', const: 'not-int' } }) }),
      schema({ tags: array({ uniqueItems: true }) }),
      schema({ tags: { type: 'string' } }),
      { $schema: DRAFT_2020_12, allOf: [valid] },
    ];
    for (const candidate of unsupported) {
      expect(compareModelOutputContains(valid, candidate).status).toBe('inconclusive');
      expect(compareModelOutputContains(candidate, valid).status).toBe('inconclusive');
    }
  });

  it('rejects oversized and non-JSON input with a fixed error', () => {
    const valid = schema({ tags: array() });
    const oversized = schema(
      Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`p${i}`, array()])),
    );
    expect(() => compareModelOutputContains(valid, oversized)).toThrow(
      'invalid or oversized input',
    );
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    expect(() => compareModelOutputContains(cycle, valid)).toThrow('invalid or oversized input');
  });
});
