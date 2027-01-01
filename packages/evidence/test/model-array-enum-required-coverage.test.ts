import { describe, expect, it } from 'vitest';
import { compareModelArrayEnumRequiredCoverage } from '../src/model-array-enum-required-coverage.js';

const schema = (properties: Record<string, unknown>) => ({ type: 'object', properties });
const array = (maxItems: number, values: unknown[], contains: unknown[]) => ({
  type: 'array',
  maxItems,
  items: { type: ['string', 'number', 'boolean', 'null'], enum: values },
  contains,
});
const clause = (...values: unknown[]) => ({ enum: values });

describe('ModelGuard array enum required coverage', () => {
  it('finds two witnesses for pairwise overlaps without a universal member', () => {
    const before = schema({
      tags: array(2, ['a', 'b', 'c'], [clause('a', 'b'), clause('b', 'c'), clause('a', 'c')]),
    });
    const after = schema({
      tags: array(1, ['a', 'b', 'c'], [clause('a', 'b'), clause('b', 'c'), clause('a', 'c')]),
    });
    expect(compareModelArrayEnumRequiredCoverage(before, after).diagnostics).toEqual([
      {
        code: 'newly-impossible-required-coverage',
        property: 'tags',
        minimumDistinctItems: 2,
        maxItems: 1,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('allows one shared witness and exact capacity', () => {
    const shared = [clause('x', 'a'), clause('x', 'b'), clause('x', 'c')];
    const exact = [clause('a'), clause('b'), clause('c')];
    const result = compareModelArrayEnumRequiredCoverage(
      schema({
        shared: array(2, ['x', 'a', 'b', 'c'], shared),
        exact: array(4, ['a', 'b', 'c'], exact),
      }),
      schema({
        shared: array(1, ['x', 'a', 'b', 'c'], shared),
        exact: array(3, ['a', 'b', 'c'], exact),
      }),
    );
    expect(result).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('reports disjoint clauses when their witness count exceeds capacity', () => {
    const clauses = [clause('a'), clause('b'), clause('c')];
    const result = compareModelArrayEnumRequiredCoverage(
      schema({ tags: array(3, ['a', 'b', 'c'], clauses) }),
      schema({ tags: array(2, ['a', 'b', 'c'], clauses) }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'newly-impossible-required-coverage',
        property: 'tags',
        minimumDistinctItems: 3,
        maxItems: 2,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('treats a clause with an empty intersection with the item enum as impossible', () => {
    const result = compareModelArrayEnumRequiredCoverage(
      schema({ tags: array(1, ['a'], [clause('a')]) }),
      schema({ tags: array(1, ['a'], [clause('missing')]) }),
    );
    expect(result.diagnostics[0]).toMatchObject({ minimumDistinctItems: null, maxItems: 1 });
  });

  it('uses JSON scalar identity across mixed types and integer/number spellings', () => {
    const before = schema({
      values: array(2, [1, '1', true, null], [clause(1, '1'), clause(true, null)]),
    });
    const after = schema({
      values: array(1, [1, '1', true, null], [clause(1, '1'), clause(true, null)]),
    });
    expect(compareModelArrayEnumRequiredCoverage(before, after).diagnostics).toHaveLength(1);
  });

  it('keeps pre-existing impossibility quiet and orders diagnostics deterministically', () => {
    const result = compareModelArrayEnumRequiredCoverage(
      schema({
        z: array(1, ['a', 'b'], [clause('a'), clause('b')]),
        a: array(2, ['a', 'b'], [clause('a'), clause('b')]),
      }),
      schema({
        z: array(1, ['a', 'b'], [clause('a'), clause('b')]),
        a: array(1, ['a', 'b'], [clause('a'), clause('b')]),
      }),
    );
    expect(
      result.diagnostics.map((diagnostic) =>
        'property' in diagnostic ? diagnostic.property : diagnostic.code,
      ),
    ).toEqual(['a']);
  });

  it('returns inconclusive for unsupported or excessive searches', () => {
    const valid = schema({ tags: array(2, ['a', 'b'], [clause('a'), clause('b')]) });
    for (const after of [
      schema({ tags: { ...array(1, ['a', 'b'], [clause('a')]), minItems: 1 } }),
      schema({ tags: array(1, ['a', 'b'], [{ enum: ['a'], minContains: 2 }]) }),
      schema({
        tags: array(
          1,
          Array.from({ length: 33 }, (_, i) => `v${i}`),
          [clause('v0')],
        ),
      }),
    ])
      expect(compareModelArrayEnumRequiredCoverage(valid, after).status).toBe('inconclusive');
  });
});
