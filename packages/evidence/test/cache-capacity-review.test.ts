import { describe, expect, it } from 'vitest';
import { reviewCacheCapacity } from '../src/cache-capacity-review.js';

const declaration = (
  environment: string,
  resource: string,
  bytes: unknown,
  file = 'cache.yaml',
) => ({
  environment,
  resource,
  maximum: { state: 'known' as const, bytes },
  source: { file, line: 8 },
});
const requirement = (
  environment: string,
  resource: string,
  bytes: unknown,
  file = 'budget.yaml',
) => ({
  environment,
  resource,
  budget: { state: 'known' as const, bytes },
  source: { file, line: 3 },
});
const run = (declarations: unknown[], requirements: unknown[]) =>
  reviewCacheCapacity({ declarations, requirements }).observations;

describe('offline cache capacity review', () => {
  it('compares explicit byte limits at and above the supplied budget, including zero', () => {
    expect(
      run([declaration('prod', 'redis', 1024)], [requirement('prod', 'redis', 1024)])[0],
    ).toMatchObject({ code: 'exact-budget', declaredBytes: 1024, requiredBytes: 1024 });
    expect(
      run([declaration('prod', 'redis', 1025)], [requirement('prod', 'redis', 1024)])[0],
    ).toMatchObject({ code: 'over-budget', declaredBytes: 1025, requiredBytes: 1024 });
    expect(
      run([declaration('prod', 'redis', 0)], [requirement('prod', 'redis', 0)])[0],
    ).toMatchObject({ code: 'exact-budget', declaredBytes: 0, requiredBytes: 0 });
  });

  it('keeps unset and unknown separate and does not compare either as zero', () => {
    for (const value of [{ state: 'unset' }, { state: 'unknown' }]) {
      expect(
        run(
          [{ environment: 'prod', resource: 'redis', maximum: value, source: { file: 'c' } }],
          [requirement('prod', 'redis', 0)],
        )[0]?.code,
      ).toBe('limit-not-comparable');
    }
  });

  it('reports missing independent requirements and missing declarations', () => {
    expect(run([declaration('prod', 'redis', 10)], [])[0]?.code).toBe('missing-requirement');
    expect(run([], [requirement('prod', 'redis', 10)])[0]?.code).toBe('missing-declaration');
  });

  it('surfaces conflicting records with every stable source and never chooses the last', () => {
    const result = run(
      [declaration('prod', 'redis', 10, 'z.yaml'), declaration('prod', 'redis', 11, 'a.yaml')],
      [requirement('prod', 'redis', 20)],
    );
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      code: 'conflicting-declarations',
      evidenceLevel: 'model_inferred',
    });
    expect(result[0]?.declaredBytes).toBeUndefined();
    expect(result[0]?.sources.map((source) => source.file)).toEqual([
      'a.yaml',
      'budget.yaml',
      'z.yaml',
    ]);
  });

  it('keeps identical resource names in separate environments independent', () => {
    const result = run(
      [declaration('prod', 'redis', 20), declaration('staging', 'redis', 10)],
      [requirement('prod', 'redis', 10), requirement('staging', 'redis', 10)],
    );
    expect(result.map(({ environment, code }) => [environment, code])).toEqual([
      ['prod', 'over-budget'],
      ['staging', 'exact-budget'],
    ]);
  });

  it.each([NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    'reports invalid declared number %s',
    (bytes) => {
      expect(
        run([declaration('prod', 'redis', bytes)], [requirement('prod', 'redis', 10)])[0]?.code,
      ).toBe('invalid-declared-limit');
    },
  );

  it('reports invalid supplied budgets and rejects unsafe coordinates and oversized inputs', () => {
    expect(
      run([declaration('prod', 'redis', 10)], [requirement('prod', 'redis', -1)])[0]?.code,
    ).toBe('invalid-required-budget');
    expect(() =>
      reviewCacheCapacity({
        declarations: [{ ...declaration('prod', 'redis', 10), source: { file: ' ', line: 0 } }],
        requirements: [],
      }),
    ).toThrow();
    expect(() =>
      reviewCacheCapacity({
        declarations: Array.from({ length: 1001 }, () => declaration('p', 'r', 1)),
        requirements: [],
      }),
    ).toThrow();
  });
});
