import { describe, expect, it } from 'vitest';
import { reviewCacheSharedBudget } from '../src/cache-shared-budget.js';

const member = (resource: string, bytes: unknown, file = `${resource}.yaml`) => ({
  resource,
  maximum: { state: 'known' as const, bytes },
  source: { file, line: 4 },
});
const pool = (environment: string, identity: string, budget: unknown, members: unknown[]) => ({
  environment,
  pool: identity,
  budget: { state: 'known' as const, bytes: budget },
  source: { file: 'pools.yaml', line: 2 },
  members,
});
const review = (pools: unknown[]) => reviewCacheSharedBudget({ pools }).observations;

describe('offline shared cache budget review', () => {
  it('finds an overcommitted pool when each cache is within the pool budget individually', () => {
    expect(
      review([pool('prod', 'workers', 100, [member('a', 60), member('b', 60)])])[0],
    ).toMatchObject({
      code: 'overcommitted-pool',
      environment: 'prod',
      pool: 'workers',
      totalBytes: 120,
      budgetBytes: 100,
      evidenceLevel: 'model_inferred',
    });
  });

  it('treats a sum equal to the supplied shared budget as exact', () => {
    expect(
      review([pool('prod', 'workers', 100, [member('a', 40), member('b', 60)])])[0],
    ).toMatchObject({
      code: 'exact-budget',
      totalBytes: 100,
      budgetBytes: 100,
    });
  });

  it('rejects duplicate resource assignments and retains all member locations', () => {
    const result = review([
      pool('prod', 'one', 100, [member('a', 20, 'first.yaml'), member('a', 30, 'second.yaml')]),
    ])[0];
    expect(result).toMatchObject({ code: 'duplicate-resource-assignment' });
    expect(result?.members.map(({ file }) => file)).toEqual(['first.yaml', 'second.yaml']);
  });

  it('keeps same pool identity in separate environments independent', () => {
    expect(
      review([
        pool('prod', 'workers', 100, [member('a', 60), member('b', 60)]),
        pool('stage', 'workers', 100, [member('a', 50), member('b', 50)]),
      ]).map(({ environment, code }) => [environment, code]),
    ).toEqual([
      ['prod', 'overcommitted-pool'],
      ['stage', 'exact-budget'],
    ]);
  });

  it('distinguishes an incomplete membership declaration and an unknown total', () => {
    expect(
      review([
        pool('prod', 'workers', 100, [
          member('a', 10),
          { resource: 'b', source: { file: 'b.yaml' } },
        ]),
      ])[0]?.code,
    ).toBe('incomplete-membership');
    expect(
      review([
        pool('prod', 'workers', 100, [
          member('a', 10),
          { resource: 'b', maximum: { state: 'unknown' }, source: { file: 'b.yaml' } },
        ]),
      ])[0]?.code,
    ).toBe('unknown-total');
  });

  it('reports safe integer sum overflow as an unknown total', () => {
    expect(
      review([
        pool('prod', 'workers', Number.MAX_SAFE_INTEGER, [
          member('a', Number.MAX_SAFE_INTEGER),
          member('b', 1),
        ]),
      ])[0],
    ).toMatchObject({ code: 'unknown-total', reason: 'arithmetic-overflow' });
  });
});
