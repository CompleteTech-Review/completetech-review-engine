import { describe, expect, it } from 'vitest';
import { compareModelOutputDisjointContains } from '../src/model-output-disjoint-contains.js';

const DRAFT_2020_12 = 'https://json-schema.org/draft/2020-12/schema';
const DRAFT_2019_09 = 'https://json-schema.org/draft/2019-09/schema';
const schema = (properties: Record<string, unknown>, dialect = DRAFT_2020_12) => ({
  $schema: dialect,
  type: 'object',
  properties,
});
const array = (branches: unknown[], maxItems: unknown = 3) => ({
  type: 'array',
  maxItems,
  allOf: branches,
});
const contains = (values: unknown[], minContains?: unknown) => ({
  contains: { type: 'string', enum: values },
  ...(minContains === undefined ? {} : { minContains }),
});
const result = (path: string[], requiredCapacity: number) => ({
  code: 'newly-impossible-disjoint-contains',
  path,
  requiredCapacity,
  evidenceLevel: 'model_inferred',
});

describe('ModelGuard output disjoint contains capacity', () => {
  it('reports two disjoint allOf contains minima exceeding maxItems', () => {
    expect(
      compareModelOutputDisjointContains(
        schema({ values: { type: 'array', maxItems: 3 } }),
        schema({ values: array([contains(['a', 'b'], 2), contains(['x', 'y'], 2)], 3) }),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [result(['values'], 4)] });
  });

  it('allows equality at capacity and applies minContains defaults independently', () => {
    expect(
      compareModelOutputDisjointContains(
        schema({ values: { type: 'array', maxItems: 2 } }),
        schema({ values: array([contains(['a']), contains(['b'], 1)], 2) }),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compareModelOutputDisjointContains(
        schema({ values: { type: 'array', maxItems: 1 } }),
        schema({ values: array([contains(['a']), contains(['b'], 0)], 1) }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('does not report a path that was already impossible in the before schema', () => {
    const impossible = schema({ values: array([contains(['a'], 2), contains(['b'], 2)], 3) });
    expect(compareModelOutputDisjointContains(impossible, impossible).diagnostics).toEqual([]);
  });

  it('is stable when allOf branches are reordered and enum values are duplicated', () => {
    const before = schema({ values: { type: 'array', maxItems: 2 } });
    const a = contains(['a', 'a'], 2);
    const b = contains(['b', 'b'], 1);
    expect(
      compareModelOutputDisjointContains(before, schema({ values: array([a, b], 2) })).diagnostics,
    ).toEqual([result(['values'], 3)]);
    expect(
      compareModelOutputDisjointContains(before, schema({ values: array([b, a], 2) })).diagnostics,
    ).toEqual([result(['values'], 3)]);
  });

  it('does not sum minima when domains overlap', () => {
    expect(
      compareModelOutputDisjointContains(
        schema({ values: { type: 'array', maxItems: 2 } }),
        schema({ values: array([contains(['a', 'b'], 2), contains(['b', 'c'], 2)], 2) }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('requires both branches on the same finite bounded array', () => {
    const valid = schema({ values: array([contains(['a'], 2), contains(['b'], 2)], 3) });
    for (const candidate of [
      schema({ values: { type: 'array', allOf: [contains(['a'], 2), contains(['b'], 2)] } }),
      schema({ values: { type: 'array', maxItems: 3, allOf: [contains(['a'], 2)] } }),
      schema({
        values: { type: 'array', maxItems: 3, allOf: [contains(['a'], 2), { minContains: 2 }] },
      }),
    ]) {
      expect(
        compareModelOutputDisjointContains(
          schema({ values: { type: 'array', maxItems: 3 } }),
          candidate,
        ).status,
      ).toBe('inconclusive');
    }
    expect(compareModelOutputDisjointContains(valid, valid).diagnostics).toEqual([]);
  });

  it('rejects malformed enum values, unsafe arithmetic, and unsupported dialects', () => {
    const baseline = schema({ values: { type: 'array', maxItems: 3 } });
    const cases = [
      schema({ values: array([contains(['a', 1], 2), contains(['b'], 2)], 3) }),
      schema({
        values: array(
          [contains(['a'], Number.MAX_SAFE_INTEGER), contains(['b'], 1)],
          Number.MAX_SAFE_INTEGER,
        ),
      }),
      schema({
        values: array(
          [contains(['a'], Number.MAX_SAFE_INTEGER), contains(['b'], Number.MAX_SAFE_INTEGER)],
          Number.MAX_SAFE_INTEGER,
        ),
      }),
    ];
    for (const candidate of cases) {
      expect(compareModelOutputDisjointContains(baseline, candidate).status).toBe('inconclusive');
    }
    expect(
      compareModelOutputDisjointContains(
        schema({ values: array([contains(['a'], 2), contains(['b'], 2)], 3) }, DRAFT_2019_09),
        schema(
          { values: array([contains(['a'], 2), contains(['b'], 2)], 3) },
          'http://json-schema.org/draft-07/schema#',
        ),
      ).status,
    ).toBe('inconclusive');
  });
});
