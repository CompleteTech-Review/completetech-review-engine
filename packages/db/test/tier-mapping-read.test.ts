import { describe, expect, it } from 'vitest';
import { createModelPoolStore } from '../src/model-pool-store.js';
import type { TenantDatabase, TenantQueries } from '../src/tenant-database.js';

const tenant = '11111111-1111-1111-1111-111111111111';
const otherTenant = '22222222-2222-2222-2222-222222222222';
const id = '33333333-3333-3333-3333-333333333333';
const pool = '44444444-4444-4444-4444-444444444444';
const model = '55555555-5555-5555-5555-555555555555';

describe('exact tier mapping read', () => {
  it('returns each named tier and its exact pool membership without granting approval', async () => {
    for (const tier of ['router', 'standard', 'deep', 'verifier', 'remediation']) {
      const queries: unknown[][] = [];
      const db = {
        transaction: async (scope: string, work: (q: TenantQueries) => Promise<unknown>) =>
          work({
            query: async (_sql: string, values: unknown[]) => {
              queries.push(values);
              return {
                rows:
                  scope === tenant && values[0] === tenant && values[1] === id && values[2] === 1
                    ? [
                        {
                          tier_key: tier,
                          pool_id: pool,
                          pool_version: 2,
                          model_id: model,
                          model_version: 3,
                        },
                      ]
                    : [],
              };
            },
          } as unknown as TenantQueries),
      } as unknown as TenantDatabase;
      const store = createModelPoolStore(db);
      expect(await store.getTierMapping(tenant, { id, version: 1 })).toEqual({
        id,
        version: 1,
        tierKey: tier,
        poolId: pool,
        poolVersion: 2,
        members: [{ modelId: model, modelVersion: 3 }],
      });
      expect(queries[0]).toEqual([tenant, id, 1]);
      expect(await store.getTierMapping(otherTenant, { id, version: 1 })).toBeNull();
      expect(await store.getTierMapping(tenant, { id, version: 2 })).toBeNull();
    }
  });

  it('rejects invalid identities before accessing the database and sanitizes database failures', async () => {
    let called = false;
    const db = {
      transaction: async () => {
        called = true;
        throw new Error('private');
      },
    } as unknown as TenantDatabase;
    const store = createModelPoolStore(db);
    await expect(store.getTierMapping(tenant, { id, version: 0 })).rejects.toMatchObject({
      reason: 'invalid_input',
    });
    expect(called).toBe(false);
    await expect(store.getTierMapping(tenant, { id, version: 1 })).rejects.toMatchObject({
      reason: 'unavailable',
      message: 'Model registry unavailable',
    });
  });
});
